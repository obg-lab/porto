// The panel's reads and writes. They call the same use cases as the REST API, without HTTP.
import { z } from "zod";
import { invitationInput } from "../accounts/input";
import type { createInvitations } from "../accounts/invitations";
import type { createAccounts } from "../accounts/service";
import { memberGroupInput, resourceEditInput, resourceInput } from "../access/input";
import type { ChangeSummary, createAccess } from "../access/service";
import type { createHistory } from "../history/service";
import type { AdminSession } from "../identity/browser-session";
import type { createClientManagement } from "../identity/client-management";
import { createInput, editInput } from "../identity/input";
import { type createIdentity, IdentityError } from "../identity/service";
import { describeEvent } from "./events";
import { type ChangeKind, confirmLabel, type Impact, impactOf } from "./impact";
import { type InvitationFilters, invitationsHref } from "./invitations";
import { adminOperation } from "./operation";
import { grantReasons, type MemberFilters, membersHref, roleNames, unlockText } from "./members";
import type { RejectedStatus } from "./session";

export type AdminServices = {
  identity: Pick<ReturnType<typeof createIdentity>, "list" | "get" | "create" | "edit" | "remove" | "resetMfa">;
  access: ReturnType<typeof createAccess>;
  history: ReturnType<typeof createHistory>;
  clients: Pick<ReturnType<typeof createClientManagement>, "list">;
  invitations: Pick<ReturnType<typeof createInvitations>, "list" | "create" | "resend" | "cancel">;
  accounts: Pick<ReturnType<typeof createAccounts>, "emailStatus" | "sendVerification">;
};

/** Something to remove before a deletion can happen, and where to do it. */
export type Blocker = { label: string; href?: string };

export type ActionResult<T = null> =
  | { status: "ok"; data: T }
  | { status: "denied"; reason: RejectedStatus }
  | { status: "invalid"; errors: Record<string, string> }
  | { status: "conflict"; message: string }
  | { status: "blocked"; message: string; blockers: Blocker[] }
  | { status: "failed"; message: string; requestId?: string };

const id = z.string().min(1).max(128);
const userIdInput = z.strictObject({ userId: id });
const invitationIdInput = z.strictObject({ invitationId: id });
const resourceFormInput = z.strictObject({ name: z.unknown(), key: z.unknown(), type: z.unknown(), url: z.string().optional() });
const resourceUpdateInput = z.strictObject({ resourceId: id, name: z.unknown(), url: z.string() });
const resourceIdInput = z.strictObject({ resourceId: id });
const groupUpdateInput = z.strictObject({ memberGroupId: id, name: z.unknown() });
const groupIdInput = z.strictObject({ memberGroupId: id });
const updateInput = z.strictObject({ userId: id, name: z.unknown(), email: z.unknown(), group: z.unknown().optional() });
const accessChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("grant"), resourceId: id, userId: id.optional(), memberGroupId: id.optional() })
    .refine(({ userId, memberGroupId }) => (userId === undefined) !== (memberGroupId === undefined)),
  z.strictObject({ kind: z.literal("revoke"), grantId: id }),
  z.strictObject({ kind: z.literal("join"), memberGroupId: id, userId: id }),
  z.strictObject({ kind: z.literal("leave"), memberGroupId: id, userId: id }),
]);
export type AccessChange = z.infer<typeof accessChange>;
export type Review = { kind: ChangeKind; impact: Impact; label: string };

const fieldErrors: Record<string, string> = {
  name: "Informe um nome com até 100 caracteres.",
  email: "Informe um e-mail válido.",
  password: "Use de 12 a 128 caracteres.",
  group: "Escolha um papel administrativo.",
  key: "Use de 1 a 64 letras minúsculas sem acento, números ou hífens.",
  url: "Informe um endereço que comece com https://.",
  type: "Escolha o tipo do recurso.",
};

const invalidField = (field: string, message: string): ActionResult<never> => ({ status: "invalid", errors: { [field]: message } });

const listedBlockers = 20;
const hiddenBlocker = (count: number): Blocker[] => count ? [{
  label: count === 1
    ? "Há também 1 conta que você não pode ver. Peça a um proprietário."
    : `Há também ${count} contas que você não pode ver. Peça a um proprietário.`,
}] : [];

/** The first items by name, then how many more there are. */
const capped = <T>(items: T[], toBlocker: (item: T) => Blocker, rest: (more: number) => Blocker): Blocker[] => [
  ...items.slice(0, listedBlockers).map(toBlocker),
  ...items.length > listedBlockers ? [rest(items.length - listedBlockers)] : [],
];

async function everyClient({ clients }: AdminServices, actorId: string) {
  const all = [];
  let cursor: string | undefined;
  do {
    const page = await clients.list(actorId, { limit: 100, cursor });
    all.push(...page.clients);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return all;
}

async function resourceBlockers(services: AdminServices, actorId: string, resourceId: string) {
  const { access, identity } = services;
  const [grants, groups, clients, hidden] = await Promise.all([
    access.listGrants(actorId, { resourceId }),
    access.listMemberGroups(actorId),
    everyClient(services, actorId),
    access.hiddenBlockers(actorId, { resourceId }),
  ]);
  const including = groups.filter((group) => grants.some((grant) => grant.memberGroupId === group.id));
  const direct = grants.flatMap((grant) => grant.userId ? [grant.userId] : []);
  const people = await Promise.all(direct.slice(0, listedBlockers).map((userId) => identity.get(actorId, userId)));
  const linked = clients.filter((client) => client.accessResourceIds.includes(resourceId));
  return [
    ...including.map((group) => ({ label: `O grupo ${group.name} inclui este recurso`, href: "/admin/access" })),
    ...people.map((person) => ({ label: `Concessão manual para ${person.name}`, href: `/admin/members/${person.id}` })),
    ...direct.length > listedBlockers ? [{
      label: `E mais ${direct.length - listedBlockers} concessões manuais`, href: membersHref({ directResourceId: resourceId }),
    }] : [],
    ...linked.map((client) => ({ label: `O aplicativo ${client.name} está ligado a este recurso`, href: "/admin/apps" })),
    ...hiddenBlocker(hidden),
  ];
}

async function groupBlockers({ access }: AdminServices, actorId: string, memberGroupId: string) {
  const [members, grants, resources, hidden] = await Promise.all([
    access.listMembers(actorId, memberGroupId),
    access.listGrants(actorId, { memberGroupId }),
    access.listResources(actorId),
    access.hiddenBlockers(actorId, { memberGroupId }),
  ]);
  const included = resources.filter((resource) => grants.some((grant) => grant.resourceId === resource.id));
  return [
    ...capped(members, (member) => ({ label: `${member.name} participa do grupo`, href: `/admin/members/${member.id}` }),
      (more) => ({ label: `E mais ${more} pessoas`, href: membersHref({ memberGroupId }) })),
    ...included.map((resource) => ({ label: `O grupo inclui o recurso ${resource.name}`, href: "/admin/access" })),
    ...hiddenBlocker(hidden),
  ];
}

const invalid = (error: z.ZodError): ActionResult<never> => ({
  status: "invalid",
  errors: Object.fromEntries(error.issues.map((issue) => {
    const field = String(issue.path[0] ?? "");
    return [field, fieldErrors[field] ?? "Valor inválido."];
  })),
});

const gone = (what: string): ActionResult<never> =>
  ({ status: "conflict", message: `${what} não existe mais. Recarregue a página.` });
const answers: Record<string, ActionResult<never>> = {
  email_in_use: { status: "invalid", errors: { email: "Já existe uma conta com este e-mail." } },
  grant_exists: { status: "conflict", message: "Este acesso já foi concedido. Recarregue a página para ver a situação atual." },
  user_not_found: gone("Esta conta"),
  resource_not_found: gone("Este recurso"),
  member_group_not_found: gone("Este grupo de membros"),
  grant_not_found: gone("Esta concessão"),
  invitation_not_found: gone("Este convite"),
  invitation_closed: { status: "conflict", message: "Este convite já foi aceito ou cancelado. Recarregue a página." },
  email_already_verified: { status: "conflict", message: "Este e-mail já foi confirmado. Recarregue a página." },
};

/** An email that could not be requested: what stands in the way, or how long the hourly limit lasts. */
async function sending<T>(run: () => Promise<T>, inTheWay: Record<string, ActionResult<never>>): Promise<ActionResult<T>> {
  try {
    return { status: "ok", data: await run() };
  } catch (error) {
    if (!(error instanceof IdentityError)) throw error;
    if (inTheWay[error.code]) return inTheWay[error.code];
    if (error.code !== "invitation_limit") throw error;
    const minutes = Math.max(1, Math.ceil(Number(error.headers?.["Retry-After"]) / 60));
    return {
      status: "failed",
      message: "O limite de 100 e-mails de convite por hora foi atingido. Nada foi enviado. "
        + `Tente novamente em cerca de ${minutes} ${minutes === 1 ? "minuto" : "minutos"}.`,
    };
  }
}
const refusals: Record<string, string> = {
  last_owner: "É preciso manter pelo menos um proprietário. Nada foi salvo.",
  self_delete: "Você não pode excluir a própria conta. Nada foi salvo.",
  self_mfa_reset: "Você não pode redefinir o próprio segundo fator. Nada foi salvo.",
  forbidden: "Seu papel administrativo não permite esta ação. Nada foi salvo.",
};

export function createAdminPanel({ session, services }: {
  session: () => Promise<AdminSession>; services: AdminServices;
}) {
  const { identity, access, invitations, accounts } = services;
  const operation = adminOperation(session, { answers, refusals });

  /** A dry run answers with what would change; a real one with what did. */
  async function make(actorId: string, change: AccessChange, dryRun: boolean): Promise<ChangeSummary> {
    const result = await (() => {
      switch (change.kind) {
        case "grant": {
          const { resourceId, userId, memberGroupId } = change;
          return access.createGrant(actorId, { resourceId, userId, memberGroupId }, dryRun);
        }
        case "revoke": return access.removeGrant(actorId, change.grantId, dryRun);
        case "join": return access.addMember(actorId, change.memberGroupId, change.userId, dryRun);
        case "leave": return access.removeMember(actorId, change.memberGroupId, change.userId, dryRun);
      }
    })();
    return (result.preview ?? result.changes)!;
  }

  /** Deletes, or says what has to be removed first. */
  async function remove(run: () => Promise<void>, blockers: () => Promise<Blocker[]>): Promise<ActionResult> {
    try {
      await run();
      return { status: "ok", data: null };
    } catch (error) {
      if (!(error instanceof IdentityError) || error.code !== "in_use") throw error;
      return { status: "blocked", message: "Ainda está em uso. Nada foi excluído.", blockers: await blockers() };
    }
  }

  /** A duplicate belongs to the field that has it. */
  async function unique<T>(run: () => Promise<T>, fields: Record<string, [string, string]>): Promise<ActionResult<T>> {
    try {
      return { status: "ok", data: await run() };
    } catch (error) {
      const match = error instanceof IdentityError ? fields[error.code] : undefined;
      if (!match) throw error;
      return invalidField(...match);
    }
  }

  async function review(actorId: string, kind: ChangeKind, result: ChangeSummary): Promise<Review> {
    const userIds = [...new Set([...result.gained, ...result.lost].map((pair) => pair.userId))];
    const [people, resources] = await Promise.all([
      Promise.all(userIds.map((userId) => identity.get(actorId, userId)
        .then((user) => [userId, user.name] as const, (error) => {
          if (error instanceof IdentityError && error.code === "user_not_found") return [userId, "Conta excluída"] as const;
          throw error;
        }))),
      access.listResources(actorId),
    ]);
    const impact = impactOf(result, new Map(people), new Map(resources.map((resource) => [resource.id, resource.name])));
    return { kind, impact, label: confirmLabel(kind, impact) };
  }

  return {
    createPerson(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const parsed = createInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        const created = await identity.create(actorId, parsed.data);
        return { status: "ok", data: { id: created.id } };
      });
    },

    updatePerson(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const request = updateInput.safeParse(input);
        if (!request.success) return invalid(request.error);
        const { userId, ...fields } = request.data;
        const current = await identity.get(actorId, userId);
        // Send only what changed: some accounts may not have their role rewritten, even to the same value.
        const changes = Object.fromEntries(Object.entries(fields)
          .filter(([field, value]) => value !== undefined && value !== current[field as "name" | "email" | "group"]));
        if (!Object.keys(changes).length) return { status: "ok", data: null };
        const parsed = editInput.safeParse(changes);
        if (!parsed.success) return invalid(parsed.error);
        await identity.edit(actorId, userId, parsed.data);
        return { status: "ok", data: null };
      });
    },

    removePerson(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const parsed = userIdInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        await identity.remove(actorId, parsed.data.userId);
        return { status: "ok", data: null };
      });
    },

    resetSecondFactor(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const parsed = userIdInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        await identity.resetMfa(actorId, parsed.data.userId);
        return { status: "ok", data: null };
      });
    },

    invitePerson(input: unknown) {
      return operation<{ delivery: "sent" | "failed" }>(true, async ({ actorId }) => {
        const parsed = invitationInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        return sending(async () => ({ delivery: (await invitations.create(actorId, parsed.data)).delivery }), {
          invitation_pending:
            invalidField("email", "Já há um convite pendente para este e-mail. Reenvie ou cancele o convite na lista."),
        });
      });
    },

    resendInvitation(input: unknown) {
      return operation<{ delivery: "sent" | "failed" }>(true, async ({ actorId }) => {
        const parsed = invitationIdInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        const conflict = (message: string): ActionResult<never> => ({ status: "conflict", message });
        return sending(async () => ({ delivery: (await invitations.resend(actorId, parsed.data.invitationId)).delivery }), {
          email_in_use: conflict("Já existe uma conta com este e-mail. Cancele o convite."),
          invitation_pending:
            conflict("Já há outro convite pendente para este e-mail. Use o outro convite ou cancele-o antes."),
        });
      });
    },

    cancelInvitation(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const parsed = invitationIdInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        await invitations.cancel(actorId, parsed.data.invitationId);
        return { status: "ok", data: null };
      });
    },

    /** Sends the person a link to confirm their address. */
    sendVerification(input: unknown) {
      return operation<{ delivery: "sent" | "failed" }>(true, async ({ actorId }) => {
        const parsed = userIdInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        const { delivery } = await accounts.sendVerification(actorId, parsed.data.userId);
        return { status: "ok", data: { delivery } };
      });
    },

    /** "Revisar impacto": who gains and loses access. Saves nothing. */
    previewChange(input: unknown) {
      return operation<Review>(false, async ({ actorId }) => {
        const parsed = accessChange.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        return { status: "ok", data: await review(actorId, parsed.data.kind, await make(actorId, parsed.data, true)) };
      });
    },

    /** Saves the requested change and reports what it did to the data as it is now. */
    applyChange(input: unknown) {
      return operation<Review>(true, async ({ actorId }) => {
        const parsed = accessChange.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        // What the save itself did, so a change made since the review is reported.
        return { status: "ok", data: await review(actorId, parsed.data.kind, await make(actorId, parsed.data, false)) };
      });
    },

    createResource(input: unknown) {
      return operation<{ id: string }>(true, async ({ actorId }) => {
        const request = resourceFormInput.safeParse(input);
        if (!request.success) return invalid(request.error);
        const { url, ...fields } = request.data;
        const api = fields.type === "api";
        if (api && !access.mcpResource) {
          return invalidField("type", "Um recurso do tipo API exige um servidor MCP configurado pelo operador.");
        }
        const parsed = resourceInput.safeParse({ ...fields, ...(url ? { url } : {}), ...(api ? { audience: access.mcpResource } : {}) });
        if (!parsed.success) return invalid(parsed.error);
        return unique(async () => ({ id: (await access.createResource(actorId, parsed.data)).id }), {
          key_in_use: ["key", "Já existe um recurso com este identificador."],
          audience_in_use: ["type", "Já existe um recurso para o servidor MCP configurado."],
        });
      });
    },

    updateResource(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const request = resourceUpdateInput.safeParse(input);
        if (!request.success) return invalid(request.error);
        const { resourceId, name, url } = request.data;
        const parsed = resourceEditInput.safeParse({ name, url: url || null });
        if (!parsed.success) return invalid(parsed.error);
        await access.editResource(actorId, resourceId, parsed.data);
        return { status: "ok", data: null };
      });
    },

    removeResource(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const parsed = resourceIdInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        const { resourceId } = parsed.data;
        return remove(() => access.removeResource(actorId, resourceId), () => resourceBlockers(services, actorId, resourceId));
      });
    },

    createGroup(input: unknown) {
      return operation<{ id: string }>(true, async ({ actorId }) => {
        const parsed = memberGroupInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        return unique(async () => ({ id: (await access.createMemberGroup(actorId, parsed.data)).id }),
          { name_in_use: ["name", "Já existe um grupo com este nome."] });
      });
    },

    renameGroup(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const request = groupUpdateInput.safeParse(input);
        if (!request.success) return invalid(request.error);
        const parsed = memberGroupInput.safeParse({ name: request.data.name });
        if (!parsed.success) return invalid(parsed.error);
        return unique(async () => {
          await access.editMemberGroup(actorId, request.data.memberGroupId, parsed.data);
          return null;
        }, { name_in_use: ["name", "Já existe um grupo com este nome."] });
      });
    },

    removeGroup(input: unknown) {
      return operation(true, async ({ actorId }) => {
        const parsed = groupIdInput.safeParse(input);
        if (!parsed.success) return invalid(parsed.error);
        const { memberGroupId } = parsed.data;
        return remove(() => access.removeMemberGroup(actorId, memberGroupId),
          () => groupBlockers(services, actorId, memberGroupId));
      });
    },
  };
}
export type AdminPanel = ReturnType<typeof createAdminPanel>;

// Reads. The caller has already checked the session and passes the administrator's ID.

export const pageSize = 50;

export async function loadMembers(services: AdminServices, actorId: string, filters: MemberFilters) {
  const list = (cursor?: string) => services.identity.list(actorId, { ...filters, cursor, limit: pageSize });
  const [page, groups, resources] = await Promise.all([
    // A cursor from an old or edited link starts over.
    list(filters.cursor).catch((error) => {
      if (filters.cursor && error instanceof IdentityError && error.status === 400) return list();
      throw error;
    }),
    services.access.listMemberGroups(actorId),
    services.access.listResources(actorId),
  ]);
  const memberships = await services.access.membershipsOf(actorId, page.users.map((account) => account.id));
  return {
    rows: page.users.map((account) => ({
      id: account.id, name: account.name, email: account.email, role: roleNames[account.group],
      groups: (memberships.get(account.id) ?? []).map((group) => group.name),
      mfaEnabled: account.mfaEnabled,
    })),
    nextCursor: page.nextCursor,
    groups: groups.map(({ id, name }) => ({ id, name })),
    resources: resources.map(({ id, name }) => ({ id, name })),
  };
}

export async function loadMember(services: AdminServices, actorId: string, userId: string) {
  let account;
  try {
    account = await services.identity.get(actorId, userId);
  } catch (error) {
    if (error instanceof IdentityError && error.code === "user_not_found") return null;
    throw error;
  }
  const [effective, groups, memberships, grants, history, { emailVerified }] = await Promise.all([
    services.access.userAccess(actorId, userId),
    services.access.listMemberGroups(actorId),
    services.access.membershipsOf(actorId, [userId]),
    services.access.listGrants(actorId, {}),
    services.history.list(actorId, { userId, limit: 10 }),
    services.accounts.emailStatus(actorId, userId),
  ]);
  const groupName = new Map(groups.map((group) => [group.id, group.name]));
  const memberOf = memberships.get(userId) ?? [];
  const joined = new Set(memberOf.map((group) => group.id));
  return {
    person: {
      id: account.id, name: account.name, email: account.email, group: account.group, mfaEnabled: account.mfaEnabled,
      emailVerified,
    },
    groups: memberOf,
    otherGroups: groups.filter((group) => !joined.has(group.id)).map(({ id, name }) => ({ id, name })),
    access: effective.map(({ resource, entitled, reasons }) => {
      const unlockedBy = grants.filter((grant) => grant.resourceId === resource.id && grant.memberGroupId)
        .map((grant) => groupName.get(grant.memberGroupId!)!).filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "pt-BR"));
      return {
        resourceId: resource.id, name: resource.name, entitled, reasons: grantReasons(reasons),
        unlock: entitled ? null : unlockText(unlockedBy),
        directGrantId: reasons.find((reason) => reason.type === "direct")?.grantId ?? null,
      };
    }).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    events: history.events.map((event) => ({ id: event.id, occurredAt: event.occurredAt, text: describeEvent(event) })),
  };
}
export type MemberDetail = NonNullable<Awaited<ReturnType<typeof loadMember>>>;

/** Invitations, newest first. The domain leaves out owner invitations for a community_admin. */
export async function loadInvitations(services: AdminServices, actorId: string, filters: InvitationFilters) {
  const list = (cursor?: string) => services.invitations.list(actorId, { status: filters.status, cursor, limit: pageSize });
  const page = await list(filters.cursor).catch((error) => {
    if (filters.cursor && error instanceof IdentityError && error.status === 400) return list();
    throw error;
  });
  return { rows: page.invitations, nextCursor: page.nextCursor };
}

/** The access matrix: which member groups include each resource, and how many manual grants it has. */
export async function loadMatrix({ access }: AdminServices, actorId: string) {
  const [resources, groups, grants] = await Promise.all([
    access.listResources(actorId), access.listMemberGroups(actorId), access.listGrants(actorId, {}),
  ]);
  return {
    groups: groups.map(({ id, name }) => ({ id, name })),
    resources: resources.map(({ id, name, type, url, audience }) => {
      const own = grants.filter((grant) => grant.resourceId === id);
      return {
        id, name, type, destination: url ?? audience,
        manualGrants: own.filter((grant) => grant.userId).length,
        // Member group ID to the grant that includes the resource in it.
        grants: Object.fromEntries(own.flatMap((grant) => grant.memberGroupId ? [[grant.memberGroupId, grant.id]] : [])),
      };
    }).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  };
}
export type Matrix = Awaited<ReturnType<typeof loadMatrix>>;

const orNull = async <T>(code: string, run: () => Promise<T>) => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof IdentityError && error.code === code) return null;
    throw error;
  }
};
export const loadResource = ({ access }: AdminServices, actorId: string, resourceId: string) =>
  orNull("resource_not_found", () => access.getResource(actorId, resourceId));
export const loadGroup = ({ access }: AdminServices, actorId: string, memberGroupId: string) =>
  orNull("member_group_not_found", () => access.getMemberGroup(actorId, memberGroupId));

const day = 86_400_000;

/** What is left to set up, and afterwards what needs attention. */
export async function loadOverview(services: AdminServices, actorId: string, now = new Date()) {
  const { identity, access, history, clients } = services;
  const from = new Date(now.getTime() - 7 * day);
  const [resources, apps, members, withAccess, failures, pending] = await Promise.all([
    access.listResources(actorId),
    clients.list(actorId, { limit: 1 }),
    identity.list(actorId, { group: "member", limit: 1 }),
    access.accountsWithAccess(actorId),
    history.list(actorId, { type: "client_sign_out", outcome: "failure", from, limit: 100 }),
    services.invitations.list(actorId, { status: "pending", limit: 100 }),
  ]);
  const steps = [
    { id: "resource", done: resources.length > 0, label: "Criar um recurso", href: "/admin/access/resources/new" },
    { id: "app", done: apps.clients.length > 0, label: "Conectar um aplicativo", href: "/admin/apps" },
    { id: "member", done: members.users.length > 0, label: "Adicionar um membro", href: "/admin/members/new" },
    // A grant to a group with nobody in it gives no one access.
    { id: "access", done: withAccess > 0, label: "Dar acesso a um recurso", href: "/admin/access" },
  ];
  const query = new URLSearchParams({ type: "client_sign_out", outcome: "failure", from: from.toISOString() });
  return {
    steps,
    // While the installation is being set up, everyone lacks access: the steps say what to do.
    withoutAccess: steps.every((step) => step.done) ? await access.accountsWithoutAccess(actorId) : 0,
    failedSignOuts: failures.events.length
      ? { count: failures.events.length, more: Boolean(failures.nextCursor), href: `/admin/history?${query}` }
      : null,
    pendingInvitations: pending.invitations.length ? {
      count: pending.invitations.length, more: Boolean(pending.nextCursor), href: invitationsHref({ status: "pending" }),
    } : null,
  };
}
