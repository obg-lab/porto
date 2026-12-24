import { createHash } from "node:crypto";
import { and, desc, eq, exists, gt, gte, inArray, isNull, lt, ne, not, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { z } from "zod";
import { accessResource, memberGroup } from "../access/schema";
import type { Database } from "../identity/database";
import { oauthClient, session } from "../identity/federation-schema";
import { authEvents, user } from "../identity/schema";
import { actorGroup, IdentityError } from "../identity/service";
import { log } from "../logging";
import { eventDetails } from "./details";
import { categoryOf, decodeCursor, encodeCursor, type historyFilter, typesIn } from "./input";

const account = alias(user, "event_account");
const actor = alias(user, "event_actor");
const filteredUser = alias(user, "filtered_user");
const client = alias(oauthClient, "event_client");
const targetClient = alias(oauthClient, "target_client");

// Internal IDs can contain a session ID (logout deliveries), so only their hash leaves Porto.
const publicId = (id: string) => createHash("sha256").update(id).digest("base64url");

const invalidCursor = () => new IdentityError(400, "invalid_input", "Invalid cursor.");

export function createHistory(db: Database) {
  // The events after the one a cursor names, newest first. Several can share its time.
  async function after(cursor: string) {
    const [time, id] = decodeCursor(cursor) ?? [];
    if (time === undefined) throw invalidCursor();
    const ties = await db.select({ id: authEvents.id }).from(authEvents).where(eq(authEvents.occurredAt, new Date(time)));
    const last = ties.find((event) => publicId(event.id) === id);
    if (!last) throw invalidCursor();
    return sql`(${authEvents.occurredAt}, ${authEvents.id}) < (${time}, ${last.id})`;
  }

  return {
    async list(actorId: string, filter: z.infer<typeof historyFilter>) {
      const seesOwners = await actorGroup(db, actorId) === "owner";
      const { category, type, outcome, userId, clientId, from, to, limit = 50, cursor } = filter;

      // A community_admin sees an event's account only if it exists and is not an owner. A deleted
      // account's former role is unknown, so its events stay hidden too.
      const visibleAccount = seesOwners ? undefined
        : or(isNull(authEvents.accountId), ne(account.group, "owner"));
      // Matching a hidden account as actor would reveal what the response omits.
      const visibleUserFilter = seesOwners || !userId ? undefined : exists(db.select({ id: filteredUser.id })
        .from(filteredUser).where(and(eq(filteredUser.id, userId), ne(filteredUser.group, "owner"))));

      // An invitation has no account yet; one for an owner is hidden like the owner would be.
      const visibleInvitation = seesOwners ? undefined : or(
        notInArray(sql`+${authEvents.type}`, ["invitation_sent", "invitation_canceled"]),
        sql`json_extract(${authEvents.details}, '$.group') <> 'owner'`);

      const rows = await db.select({
        id: authEvents.id, occurredAt: authEvents.occurredAt, type: authEvents.type, source: authEvents.source,
        outcome: authEvents.outcome, accountId: authEvents.accountId, actorId: authEvents.actorId,
        clientId: authEvents.clientId, targetType: authEvents.targetType, targetId: authEvents.targetId,
        details: authEvents.details, accountName: account.name, actorName: actor.name, actorGroup: actor.group,
        clientName: client.name, resourceName: accessResource.name, memberGroupName: memberGroup.name,
        targetClientName: targetClient.name,
      }).from(authEvents)
        .leftJoin(account, eq(account.id, authEvents.accountId))
        .leftJoin(actor, eq(actor.id, authEvents.actorId))
        .leftJoin(client, eq(client.clientId, authEvents.clientId))
        .leftJoin(accessResource, and(eq(authEvents.targetType, "resource"), eq(accessResource.id, authEvents.targetId)))
        .leftJoin(memberGroup, and(eq(authEvents.targetType, "member_group"), eq(memberGroup.id, authEvents.targetId)))
        .leftJoin(targetClient, and(eq(authEvents.targetType, "client"), eq(targetClient.clientId, authEvents.targetId)))
        .where(and(
          visibleAccount,
          visibleUserFilter,
          visibleInvitation,
          // The unary plus keeps SQLite reading in time order instead of sorting a whole category.
          category ? inArray(sql`+${authEvents.type}`, typesIn(category)) : undefined,
          type ? eq(authEvents.type, type) : undefined,
          outcome ? eq(authEvents.outcome, outcome) : undefined,
          userId ? or(eq(authEvents.accountId, userId), eq(authEvents.actorId, userId)) : undefined,
          clientId ? eq(authEvents.clientId, clientId) : undefined,
          from ? gte(authEvents.occurredAt, from) : undefined,
          to ? lt(authEvents.occurredAt, to) : undefined,
          cursor === undefined ? undefined : await after(cursor),
        ))
        .orderBy(desc(authEvents.occurredAt), desc(authEvents.id))
        .limit(limit + 1);

      // A new target type needs a name here. An account as target also needs the owner and userId rules.
      const targetNames = (row: typeof rows[number]): Record<NonNullable<typeof row.targetType>, string | null> =>
        ({ resource: row.resourceName, member_group: row.memberGroupName, client: row.targetClientName });
      const events = rows.slice(0, limit).map((row) => ({
        id: publicId(row.id),
        occurredAt: row.occurredAt.toISOString(),
        category: categoryOf(row.type),
        type: row.type,
        source: row.source,
        outcome: row.outcome,
        account: row.accountId ? { id: row.accountId, name: row.accountName } : null,
        actor: row.actorId && (seesOwners || (row.actorGroup && row.actorGroup !== "owner"))
          ? { id: row.actorId, name: row.actorName } : null,
        client: row.clientId ? { id: row.clientId, name: row.clientName } : null,
        target: row.targetType && row.targetId
          ? { type: row.targetType, id: row.targetId, name: targetNames(row)[row.targetType] } : null,
        details: eventDetails(row.type, row.details),
      }));
      log("debug", "history.events_listed", { count: events.length });
      const last = events.length && rows.length > limit ? events[events.length - 1] : undefined;
      return {
        events,
        nextCursor: last ? encodeCursor({ occurredAt: rows[limit - 1].occurredAt, id: last.id }) : null,
      };
    },
  };
}

/**
 * Deletes events older than the retention period, one batch per statement, and returns how many.
 * The sign-ins of a live session are kept, because sign-out notices are found through them.
 */
export async function purgeHistory(db: Database, days: number, { now = new Date(), batchSize = 1000 } = {}) {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const neededForSignOut = and(
    eq(authEvents.type, "federated_sign_in"),
    exists(db.select({ id: session.id }).from(session)
      .where(and(eq(session.id, authEvents.sessionId), gt(session.expiresAt, now)))),
  )!;
  let total = 0;
  for (;;) {
    const batch = db.select({ id: authEvents.id }).from(authEvents)
      .where(and(lt(authEvents.occurredAt, cutoff), not(neededForSignOut))).limit(batchSize);
    const deleted = await db.delete(authEvents).where(inArray(authEvents.id, batch)).returning({ id: authEvents.id });
    total += deleted.length;
    if (deleted.length < batchSize) return total;
  }
}
