// Spec 006: the life of a client after registration.
import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { entitlements, type Entitlement } from "../access/entitlements";
import { accessResource, oauthClientAccessResource } from "../access/schema";
import { log } from "../logging";
import type { Database, WriteTransaction } from "./database";
import { hashClientSecret } from "./federation-auth";
import { oauthAccessToken, oauthClient, oauthClientResource, verification } from "./federation-schema";
import { type clientEditInput, validClientScopes } from "./input";
import { authEvents } from "./schema";
import { actorGroup, IdentityError } from "./service";

type DbReader = Database | WriteTransaction;
type ClientRow = typeof oauthClient.$inferSelect;
type Changes = typeof clientEditInput._output;
type ClientEvent = "client_registered" | "client_updated" | "client_disabled" | "client_enabled"
  | "client_secret_replaced" | "client_deleted";

/** A client session inside a live Porto session, which a back-channel logout ends. */
export type SignInTarget = { userId: string; sessionId: string; clientId: string; metadata: unknown; signInId: string };

export type ClientNotices = {
  sessionsOf(reader: DbReader, clientId: string): Promise<SignInTarget[]>;
  accessLossTargets(reader: DbReader, lost: Entitlement[]): Promise<SignInTarget[]>;
  deliverAccessLoss(targets: SignInTarget[]): Promise<void>;
  deliverRemoval(targets: SignInTarget[], reason: "client_disabled" | "client_deleted"): Promise<void>;
};

// The order in which changed field names are recorded.
const editableFields = [
  "name", "redirectUris", "postLogoutRedirectUris", "backchannelLogoutUri", "allowedScopes", "accessResourceIds",
] as const;
const cursorValue = z.tuple([z.string(), z.string()]);
const notFound = () => new IdentityError(404, "client_not_found", "Client not found.");
const invalid = (message: string) => new IdentityError(400, "invalid_input", message);
export const logoutUrlNotPermitted = () => invalid("The back-channel logout URL is not permitted by this installation.");

export async function requireApplicationResources(db: DbReader, ids: string[]) {
  if (!ids.length) return;
  const found = await db.select({ id: accessResource.id }).from(accessResource)
    .where(and(inArray(accessResource.id, ids), eq(accessResource.type, "application")));
  if (found.length !== ids.length) throw invalid("Access resources must be existing application resources.");
}

export async function recordClientEvent(
  tx: WriteTransaction, type: ClientEvent, actorId: string, clientId: string, details?: Record<string, string>,
) {
  await tx.insert(authEvents).values({
    id: randomUUID(), occurredAt: new Date(), type, source: "admin_api", outcome: "success",
    actorId, clientId, targetType: "client", targetId: clientId, details,
  });
}

async function findClient(db: DbReader, clientId: string) {
  const row = await db.select().from(oauthClient).where(eq(oauthClient.clientId, clientId)).get();
  if (!row) throw notFound();
  return row;
}

const logoutUrlOf = (metadata: unknown) => (metadata as { logoutUrl?: string } | null)?.logoutUrl ?? null;

// The secret hash stays in the row: a response is built only from these fields.
async function represent(db: DbReader, rows: ClientRow[]) {
  const ids = rows.map((row) => row.clientId);
  if (!ids.length) return [];
  const resources = await db.select().from(oauthClientResource).where(inArray(oauthClientResource.clientId, ids))
    .orderBy(asc(oauthClientResource.resourceId));
  const links = await db.select().from(oauthClientAccessResource).where(inArray(oauthClientAccessResource.clientId, ids))
    .orderBy(asc(oauthClientAccessResource.resourceId));
  const of = <T extends { clientId: string; resourceId: string }>(list: T[], clientId: string) =>
    list.filter((entry) => entry.clientId === clientId).map((entry) => entry.resourceId);
  return rows.map((row) => ({
    client_id: row.clientId,
    name: row.name ?? "",
    enabled: !row.disabled,
    redirectUris: row.redirectUris,
    postLogoutRedirectUris: row.postLogoutRedirectUris ?? [],
    backchannelLogoutUri: logoutUrlOf(row.metadata),
    allowedScopes: row.scopes ?? [],
    resources: of(resources, row.clientId),
    accessResourceIds: of(links, row.clientId),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }));
}

const readClient = async (db: DbReader, clientId: string) => (await represent(db, [await findClient(db, clientId)]))[0];

// Lists are compared as sets: a new order alone is not a change.
const comparable = (value: unknown) => JSON.stringify(Array.isArray(value) ? [...value].sort() : value);

// Ends what the client already holds: opaque tokens and authorization codes not yet exchanged.
async function revokeGrants(tx: WriteTransaction, clientId: string) {
  await tx.update(oauthAccessToken).set({ revoked: new Date() })
    .where(and(eq(oauthAccessToken.clientId, clientId), isNull(oauthAccessToken.revoked)));
  await tx.delete(verification).where(
    sql`case when json_valid(${verification.value}) then json_extract(${verification.value}, '$.query.client_id') end = ${clientId}`);
}

function decodeCursor(cursor: string) {
  try {
    return cursorValue.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
  } catch {
    throw invalid("Invalid cursor.");
  }
}

export function createClientManagement(db: Database, trustedLogoutUrls: Set<string>, notices: ClientNotices) {
  // Every write rechecks the actor's role inside an immediate transaction.
  const write = <T>(actorId: string, run: (tx: WriteTransaction) => Promise<T>) =>
    db.transaction(async (tx) => {
      await actorGroup(tx, actorId);
      return run(tx);
    }, { behavior: "immediate" });

  return {
    async list(actorId: string, { limit = 50, cursor }: { limit?: number; cursor?: string } = {}) {
      await actorGroup(db, actorId);
      const after = cursor === undefined ? undefined : decodeCursor(cursor);
      const rows = await db.select().from(oauthClient).where(after
        ? or(gt(oauthClient.name, after[0]), and(eq(oauthClient.name, after[0]), gt(oauthClient.clientId, after[1])))
        : undefined,
      ).orderBy(asc(oauthClient.name), asc(oauthClient.clientId)).limit(limit + 1);
      const clients = await represent(db, rows.slice(0, limit));
      const last = clients.at(-1);
      const nextCursor = rows.length > limit && last
        ? Buffer.from(JSON.stringify([last.name, last.client_id])).toString("base64url") : null;
      return { clients, nextCursor };
    },

    async get(actorId: string, clientId: string) {
      await actorGroup(db, actorId);
      return readClient(db, clientId);
    },

    async edit(actorId: string, clientId: string, changes: Changes) {
      const { client, after } = await write(actorId, async (tx) => {
        const row = await findClient(tx, clientId);
        const [current] = await represent(tx, [row]);
        const next = {
          ...current, ...changes,
          accessResourceIds: changes.accessResourceIds ?? current.accessResourceIds,
        };
        if (changes.backchannelLogoutUri !== undefined && !trustedLogoutUrls.has(changes.backchannelLogoutUri)) {
          throw logoutUrlNotPermitted();
        }
        // A client with an OAuth resource is an MCP client, for good.
        if (!validClientScopes(current.resources.length > 0, next.allowedScopes, next.accessResourceIds)) {
          throw invalid("The scopes and access resources do not fit this kind of client.");
        }
        if (changes.accessResourceIds) await requireApplicationResources(tx, changes.accessResourceIds);

        const changed = editableFields.filter((field) => comparable(next[field]) !== comparable(current[field]));
        const toggled = next.enabled !== current.enabled;
        const disabling = toggled && !next.enabled;
        const metadata = {
          ...(row.metadata as Record<string, unknown> | null),
          // The ID token claim hook needs the client ID, which older clients do not have here.
          clientId,
          logoutUrl: next.backchannelLogoutUri,
        };

        // Disabling ends every session, so it covers any lost entitlement. Targets need the links still in place.
        const removed = disabling ? [] : current.accessResourceIds.filter((id) => !next.accessResourceIds.includes(id));
        const lost: Entitlement[] = [];
        for (const resourceId of removed) lost.push(...await entitlements(tx, { resourceId }));
        const accessTargets = (await notices.accessLossTargets(tx, lost))
          .filter((target) => target.clientId === clientId);

        await tx.update(oauthClient).set({
          name: next.name, redirectUris: next.redirectUris, postLogoutRedirectUris: next.postLogoutRedirectUris,
          scopes: next.allowedScopes, disabled: !next.enabled, metadata,
          ...(changed.length || toggled ? { updatedAt: new Date() } : {}),
        }).where(eq(oauthClient.clientId, clientId));
        if (changed.includes("accessResourceIds")) {
          await tx.delete(oauthClientAccessResource).where(eq(oauthClientAccessResource.clientId, clientId));
          if (next.accessResourceIds.length) {
            await tx.insert(oauthClientAccessResource)
              .values(next.accessResourceIds.map((resourceId) => ({ clientId, resourceId })));
          }
        }
        // Also on enabling, for what an exchange in flight during the disable may have left.
        if (toggled) await revokeGrants(tx, clientId);
        const removalTargets = disabling ? await notices.sessionsOf(tx, clientId) : [];
        if (changed.length) await recordClientEvent(tx, "client_updated", actorId, clientId, { changedFields: changed.join(",") });
        if (toggled) await recordClientEvent(tx, disabling ? "client_disabled" : "client_enabled", actorId, clientId);

        const atNewUrl = (target: SignInTarget) => ({ ...target, metadata });
        return {
          client: await readClient(tx, clientId),
          after: async () => {
            await notices.deliverAccessLoss(accessTargets.map(atNewUrl));
            await notices.deliverRemoval(removalTargets.map(atNewUrl), "client_disabled");
          },
        };
      });
      log("info", "oidc.client_updated");
      await after();
      return client;
    },

    async replaceSecret(actorId: string, clientId: string) {
      const clientSecret = randomBytes(32).toString("base64url");
      await write(actorId, async (tx) => {
        await findClient(tx, clientId);
        await tx.update(oauthClient).set({ clientSecret: hashClientSecret(clientSecret), updatedAt: new Date() })
          .where(eq(oauthClient.clientId, clientId));
        await recordClientEvent(tx, "client_secret_replaced", actorId, clientId);
      });
      log("info", "oidc.client_secret_replaced");
      return { client_id: clientId, client_secret: clientSecret };
    },

    async remove(actorId: string, clientId: string) {
      const targets = await write(actorId, async (tx) => {
        await findClient(tx, clientId);
        // Collected first: the client row carries the logout URL, and its links and tokens go with it.
        const sessions = await notices.sessionsOf(tx, clientId);
        await revokeGrants(tx, clientId);
        await tx.delete(oauthClient).where(eq(oauthClient.clientId, clientId));
        await recordClientEvent(tx, "client_deleted", actorId, clientId);
        return sessions;
      });
      log("info", "oidc.client_deleted");
      await notices.deliverRemoval(targets, "client_deleted");
    },
  };
}
