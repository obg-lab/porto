// The Aplicativos screens' reads and writes (Spec 008). They call the Spec 006 use cases, without HTTP.
import { z } from "zod";
import type { createClientManagement } from "../identity/client-management";
import type { createFederation } from "../identity/federation";
import type { AdminSession } from "../identity/browser-session";
import { clientInput } from "../identity/input";
import { IdentityError } from "../identity/service";
import { adminOperation, type CurrentAdmin } from "./operation";
import type { ActionResult, AdminServices } from "./panel";

export type AppServices = Omit<AdminServices, "invitations" | "accounts"> & {
  clients: ReturnType<typeof createClientManagement>
    & { register: ReturnType<typeof createFederation>["register"] };
};

export const appsPageSize = 50;
const id = z.string().min(1).max(128);
const lines = z.string().max(30_000);
const registerInput = z.strictObject({
  kind: z.enum(["web", "mcp"]), name: z.string(), redirectUris: lines, postLogoutRedirectUris: lines,
  backchannelLogoutUri: lines, allowedScopes: z.array(z.string()).max(8).optional(),
  accessResourceIds: z.array(id).max(100).optional(),
});
const editInput = registerInput.omit({ kind: true }).extend({ clientId: id, updatedAt: z.string().max(40) });
const clientIdInput = z.strictObject({ clientId: id });
const enabledInput = z.strictObject({ clientId: id, enabled: z.boolean() });
const unlinkInput = z.strictObject({ clientId: id, accessResourceIds: z.array(id).max(100) });
const removeInput = z.strictObject({ clientId: id, confirmation: z.string().max(200) });

export type UnlinkImpact = {
  count: number; people: { id: string; name: string; resources: string[] }[]; ownersHidden: boolean;
};

const notAllowed = "Este endereço não foi permitido por quem opera a instalação.";
const gone: ActionResult<never> = { status: "conflict", message: "Este aplicativo não existe mais. Recarregue a página." };
const resourceGone: ActionResult<never> = {
  status: "conflict", message: "Um dos recursos escolhidos não existe mais. Recarregue a página.",
};

const toLines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

// URL.canParse first: the domain schema's own check throws on text that is not an address at all.
const acceptedUrl = (value: string) => URL.canParse(value) && clientInput.shape.redirectUris.element.safeParse(value).success;

const knownScopes = ["openid", "profile", "email", "entitlements"] as const;
type Scope = typeof knownScopes[number];

type Fields = z.infer<typeof registerInput>;

/** The fields as the domain takes them, or an error for each one that cannot be used. */
function validate(input: Omit<Fields, "kind">, mcp: boolean) {
  const errors: Record<string, string> = {};
  const name = input.name.trim();
  if (!name || name.length > 100) errors.name = "Informe um nome com até 100 caracteres.";

  const urls = (field: "redirectUris" | "postLogoutRedirectUris", min: number) => {
    const values = toLines(input[field]);
    const bad = values.findIndex((value) => !acceptedUrl(value));
    if (values.length < min) errors[field] = "Informe pelo menos um endereço de retorno.";
    else if (values.length > 10) errors[field] = "Use no máximo 10 endereços.";
    else if (bad >= 0) errors[field] = `A linha ${bad + 1} não é um endereço aceito. Use HTTPS, sem “#” e sem usuário ou senha.`;
    return values;
  };
  const redirectUris = urls("redirectUris", 1);
  const postLogoutRedirectUris = urls("postLogoutRedirectUris", 0);

  const backchannelLogoutUri = input.backchannelLogoutUri.trim();
  if (!acceptedUrl(backchannelLogoutUri) || !backchannelLogoutUri.startsWith("https:")) {
    errors.backchannelLogoutUri = "Informe um endereço HTTPS.";
  }

  const chosen = input.allowedScopes ?? [];
  if (chosen.some((scope) => !(knownScopes as readonly string[]).includes(scope)) && !mcp) errors.allowedScopes = "Valor inválido.";
  const allowedScopes: (Scope | "mcp:tools")[] = mcp ? ["mcp:tools"]
    : knownScopes.filter((scope) => scope === "openid" || chosen.includes(scope));
  const accessResourceIds = mcp ? [] : [...new Set(input.accessResourceIds ?? [])];
  if (accessResourceIds.length && !allowedScopes.includes("entitlements")) {
    errors.accessResourceIds = "Para vincular recursos, marque “Acesso aos recursos vinculados”.";
  }
  return { errors, values: { name, redirectUris, postLogoutRedirectUris, backchannelLogoutUri, allowedScopes, accessResourceIds } };
}

export function createAdminApps({ session, services, logoutUrls, mcpResource }: {
  session: () => Promise<AdminSession>; services: AppServices; logoutUrls: string[]; mcpResource?: string;
}) {
  const { clients, access, identity } = services;
  const checked = adminOperation(session, { answers: { client_not_found: gone } });

  /** Also refuses input that is not shaped like the screen's own requests. */
  const operation = <S extends z.ZodType, T>(
    saves: boolean, schema: S, input: unknown, run: (data: z.infer<S>, current: CurrentAdmin) => Promise<ActionResult<T>>,
  ) => checked<T>(saves, async (current) => {
    const parsed = schema.safeParse(input);
    return parsed.success ? run(parsed.data, current) : { status: "invalid", errors: { form: "Valor inválido." } };
  });

  const resourcesExist = async (actorId: string, ids: string[]) => {
    if (!ids.length) return true;
    const known = new Set((await applicationResources(services, actorId)).map((resource) => resource.id));
    return ids.every((resourceId) => known.has(resourceId));
  };

  return {
    /** The only result, with `replaceSecret`, that carries a secret. */
    register(input: unknown) {
      return operation(true, registerInput, input, async ({ kind, ...fields }, { actorId }) => {
        const mcp = kind === "mcp";
        if (mcp && !mcpResource) return { status: "invalid", errors: { kind: "Esta instalação não aceita servidores MCP." } };
        const { errors, values } = validate(fields, mcp);
        if (!errors.backchannelLogoutUri && !logoutUrls.includes(values.backchannelLogoutUri)) errors.backchannelLogoutUri = notAllowed;
        if (Object.keys(errors).length) return { status: "invalid", errors };
        if (!await resourcesExist(actorId, values.accessResourceIds)) return resourceGone;
        const created = await clients.register(actorId, { ...values, ...(mcp ? { resources: [mcpResource!] } : {}) });
        return { status: "ok", data: { id: created.client_id, name: values.name, secret: created.client_secret } };
      });
    },

    edit(input: unknown) {
      return operation(true, editInput, input, async ({ clientId, updatedAt, ...fields }, { actorId }) => {
        const current = await clients.get(actorId, clientId);
        if (current.updatedAt?.toISOString() !== updatedAt) {
          return {
            status: "conflict",
            message: "Este aplicativo foi alterado depois que você abriu a página. Recarregue para ver a versão atual; o que você digitou se perde.",
          };
        }
        const mcp = current.resources.length > 0;
        const { errors, values } = validate(fields, mcp);
        // Only what changed is sent: an address the operator has since removed must not block other edits.
        const same = (a: unknown, b: unknown) => JSON.stringify(Array.isArray(a) ? [...a].sort() : a)
          === JSON.stringify(Array.isArray(b) ? [...b].sort() : b);
        const changes = Object.fromEntries(Object.entries(values)
          .filter(([field, value]) => !(mcp && (field === "allowedScopes" || field === "accessResourceIds"))
            && !same(value, current[field as keyof typeof values])));
        if (changes.backchannelLogoutUri === undefined) delete errors.backchannelLogoutUri;
        else if (!errors.backchannelLogoutUri && !logoutUrls.includes(values.backchannelLogoutUri)) {
          errors.backchannelLogoutUri = notAllowed;
        }
        if (Object.keys(errors).length) return { status: "invalid", errors };
        if (changes.accessResourceIds && !await resourcesExist(actorId, values.accessResourceIds)) return resourceGone;
        if (Object.keys(changes).length) await clients.edit(actorId, clientId, changes);
        return { status: "ok", data: null };
      });
    },

    /** Who stops receiving a resource through this application if the links change. Saves nothing. */
    previewUnlink(input: unknown) {
      return operation<typeof unlinkInput, UnlinkImpact>(false, unlinkInput, input, async (data, { actorId, group }) => {
        const current = await clients.get(actorId, data.clientId);
        const removed = current.accessResourceIds.filter((resourceId) => !data.accessResourceIds.includes(resourceId));
        const names = new Map((await access.listResources(actorId)).map((resource) => [resource.id, resource.name]));
        const people = new Map<string, { name: string; resources: Set<string> }>();
        const add = (userId: string, name: string, resource: string) => {
          const entry = people.get(userId) ?? { name, resources: new Set<string>() };
          people.set(userId, entry);
          entry.resources.add(resource);
        };
        for (const resourceId of removed) {
          const resource = names.get(resourceId) ?? "Recurso excluído";
          for (const grant of await access.listGrants(actorId, { resourceId })) {
            if (grant.memberGroupId) {
              for (const member of await access.listMembers(actorId, grant.memberGroupId)) add(member.id, member.name, resource);
            } else if (grant.userId) {
              add(grant.userId, people.get(grant.userId)?.name ?? (await identity.get(actorId, grant.userId)).name, resource);
            }
          }
        }
        const sorted = [...people].map(([userId, { name, resources }]) => ({ id: userId, name, resources: [...resources].sort() }))
          .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
        return { status: "ok", data: { count: sorted.length, people: sorted.slice(0, 100), ownersHidden: group !== "owner" } };
      });
    },

    setEnabled(input: unknown) {
      return operation(true, enabledInput, input, async ({ clientId, enabled }, { actorId }) => {
        await clients.edit(actorId, clientId, { enabled });
        return { status: "ok", data: null };
      });
    },

    replaceSecret(input: unknown) {
      return operation(true, clientIdInput, input, async ({ clientId }, { actorId }) => {
        const replaced = await clients.replaceSecret(actorId, clientId);
        return { status: "ok", data: { secret: replaced.client_secret } };
      });
    },

    remove(input: unknown) {
      return operation(true, removeInput, input, async ({ clientId, confirmation }, { actorId }) => {
        const current = await clients.get(actorId, clientId);
        if (confirmation.trim() !== current.name) {
          return { status: "invalid", errors: { confirmation: "Digite o nome exatamente como aparece acima." } };
        }
        await clients.remove(actorId, clientId);
        return { status: "ok", data: null };
      });
    },
  };
}
export type AdminApps = ReturnType<typeof createAdminApps>;

// Reads. The caller has already checked the session and passes the administrator's ID.

export async function applicationResources({ access }: AppServices, actorId: string) {
  return (await access.listResources(actorId)).filter((resource) => resource.type === "application")
    .map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

/** The latest sign-in this administrator may see: the history hides owners from a community_admin. */
async function lastSignIn({ history }: AppServices, actorId: string, clientId: string) {
  const { events } = await history.list(actorId, { clientId, type: "federated_sign_in", outcome: "success", limit: 1 });
  return events[0]?.occurredAt ?? null;
}

export async function loadApps(services: AppServices, actorId: string, cursor?: string) {
  const list = (from?: string) => services.clients.list(actorId, { cursor: from, limit: appsPageSize });
  const [page, resources] = await Promise.all([
    // A cursor from an old or edited link starts over.
    list(cursor).catch((error) => {
      if (cursor && error instanceof IdentityError && error.status === 400) return list();
      throw error;
    }),
    services.access.listResources(actorId),
  ]);
  const names = new Map(resources.map((resource) => [resource.id, resource.name]));
  return {
    rows: await Promise.all(page.clients.map(async (client) => ({
      id: client.client_id, name: client.name, enabled: client.enabled,
      resources: client.accessResourceIds.map((resourceId) => names.get(resourceId) ?? "Recurso excluído").sort(),
      lastSignIn: await lastSignIn(services, actorId, client.client_id),
    }))),
    nextCursor: page.nextCursor,
  };
}

export async function loadApp(services: AppServices, actorId: string, clientId: string) {
  let client;
  try {
    client = await services.clients.get(actorId, clientId);
  } catch (error) {
    if (error instanceof IdentityError && error.code === "client_not_found") return null;
    throw error;
  }
  const names = new Map((await services.access.listResources(actorId)).map((resource) => [resource.id, resource.name]));
  return {
    id: client.client_id, name: client.name, enabled: client.enabled,
    mcpResource: client.resources[0] ?? null,
    redirectUris: client.redirectUris, postLogoutRedirectUris: client.postLogoutRedirectUris,
    backchannelLogoutUri: client.backchannelLogoutUri ?? "",
    scopes: ["openid", "profile", "email", "entitlements", "mcp:tools"].filter((scope) => client.allowedScopes.includes(scope)),
    resources: client.accessResourceIds.map((resourceId) => ({ id: resourceId, name: names.get(resourceId) ?? "Recurso excluído" }))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    updatedAt: client.updatedAt?.toISOString() ?? "",
    lastSignIn: await lastSignIn(services, actorId, clientId),
  };
}
export type AppDetail = NonNullable<Awaited<ReturnType<typeof loadApp>>>;

/**
 * The sign-out addresses a form may list. The operator's allowlist is not a secret to an administrator, who
 * reads these addresses on registered applications, but an entry that could carry a credential is left out.
 */
export function shownLogoutUrls(allowed: string[]) {
  const urls = allowed.filter((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  });
  return { urls, omitted: urls.length < allowed.length };
}
