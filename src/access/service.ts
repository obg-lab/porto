import { randomUUID } from "node:crypto";
import { and, asc, count, eq, ne, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Database, WriteTransaction } from "../identity/database";
import { authEvents, user } from "../identity/schema";
import { actorGroup, IdentityError } from "../identity/service";
import { errorDetails, log } from "../logging";
import { type Entitlement, entitledUserIds, entitlementChanges, entitlements } from "./entitlements";
import type { grantFilter, grantInput, memberGroupInput, resourceEditInput, resourceInput } from "./input";
import { accessGrant, accessResource, memberGroup, memberGroupMembership, oauthClientAccessResource } from "./schema";

export type AccessOptions = {
  /** Called after a committed change with the entitlements that ended. */
  onAccessLost?: (lost: Entitlement[]) => Promise<void>;
  /** The only audience an API resource may have. Without it, API resources cannot be created. */
  mcpResource?: string;
};

const previewLimit = 100;

const resourceFields = {
  id: accessResource.id, key: accessResource.key, name: accessResource.name, type: accessResource.type,
  url: accessResource.url, audience: accessResource.audience,
};
const memberGroupFields = { id: memberGroup.id, name: memberGroup.name };
const grantFields = {
  id: accessGrant.id, resourceId: accessGrant.resourceId,
  userId: accessGrant.userId, memberGroupId: accessGrant.memberGroupId,
};
const userFields = { id: user.id, name: user.name, email: user.email, group: user.group };

type DbReader = Database | WriteTransaction;
type Group = Awaited<ReturnType<typeof actorGroup>>;
type Change<T> = { scope: Partial<Entitlement>; apply?: () => Promise<T> };

const conflict = (code: string, message: string) => new IdentityError(409, code, message);
const inUse = () => conflict("in_use", "It is still in use.");
const resourceNotFound = () => new IdentityError(404, "resource_not_found", "Resource not found.");
const memberGroupNotFound = () => new IdentityError(404, "member_group_not_found", "Member group not found.");
const grantNotFound = () => new IdentityError(404, "grant_not_found", "Grant not found.");
const userNotFound = () => new IdentityError(404, "user_not_found", "User not found.");
const grantExists = () => conflict("grant_exists", "This grant already exists.");

// The checks inside each transaction normally report duplicates. This covers a writer that gets past them.
const uniqueConflicts = [
  ["access_resource.key", () => conflict("key_in_use", "Key is already in use.")],
  ["access_resource.audience", () => conflict("audience_in_use", "Audience is already in use.")],
  ["member_group.name", () => conflict("name_in_use", "Name is already in use.")],
  ["access_grant.", grantExists],
] as const;

export function uniqueConflict(error: unknown) {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    const column = /UNIQUE constraint failed: (\S+)/.exec(current.message)?.[1];
    const match = column && uniqueConflicts.find(([prefix]) => column.startsWith(prefix));
    if (match) return match[1]();
    current = current.cause;
  }
  return error;
}

/** What a change does, or did: at most 100 entries in each list, and accounts the actor cannot see only counted. */
export type ChangeSummary = {
  gained: Entitlement[]; lost: Entitlement[]; gainedTotal: number; lostTotal: number; otherAccounts: number;
};

class Preview extends Error {
  constructor(readonly result: ChangeSummary) {
    super("preview");
  }
}

async function findResource(db: DbReader, id: string) {
  const found = await db.select(resourceFields).from(accessResource).where(eq(accessResource.id, id)).get();
  if (!found) throw resourceNotFound();
  return found;
}

async function findMemberGroup(db: DbReader, id: string) {
  const found = await db.select(memberGroupFields).from(memberGroup).where(eq(memberGroup.id, id)).get();
  if (!found) throw memberGroupNotFound();
  return found;
}

// A community_admin cannot see owner accounts, so for them an owner does not exist.
async function findUser(db: DbReader, actor: Group, id: string) {
  const found = await db.select(userFields).from(user).where(eq(user.id, id)).get();
  if (!found || (actor !== "owner" && found.group === "owner")) throw userNotFound();
  return found;
}

async function hiddenAccounts(db: DbReader, actor: Group) {
  if (actor === "owner") return new Set<string>();
  const owners = await db.select({ id: user.id }).from(user).where(eq(user.group, "owner"));
  return new Set(owners.map(({ id }) => id));
}

async function summarize(
  tx: WriteTransaction, actor: Group, changes: ReturnType<typeof entitlementChanges>,
): Promise<ChangeSummary> {
  const hidden = await hiddenAccounts(tx, actor);
  const order = (a: Entitlement, b: Entitlement) =>
    a.userId.localeCompare(b.userId) || a.resourceId.localeCompare(b.resourceId);
  const visible = (list: Entitlement[]) => list.filter(({ userId }) => !hidden.has(userId)).sort(order);
  const gained = visible(changes.gained);
  const lost = visible(changes.lost);
  const others = [...changes.gained, ...changes.lost].filter(({ userId }) => hidden.has(userId));
  return {
    gained: gained.slice(0, previewLimit), lost: lost.slice(0, previewLimit),
    gainedTotal: gained.length, lostTotal: lost.length,
    otherAccounts: new Set(others.map(({ userId }) => userId)).size,
  };
}

async function record(
  tx: WriteTransaction,
  event: Pick<typeof authEvents.$inferInsert, "type" | "accountId" | "actorId" | "targetType" | "targetId" | "details">,
) {
  await tx.insert(authEvents).values({
    id: randomUUID(), occurredAt: new Date(), source: "admin_api", outcome: "success", ...event,
  });
}

function grantEvent(
  type: "access_granted" | "access_revoked",
  actorId: string,
  { id, resourceId, userId, memberGroupId }: { id: string; resourceId: string; userId: string | null; memberGroupId: string | null },
) {
  return {
    type, actorId, accountId: userId, targetType: "resource" as const, targetId: resourceId,
    details: { grantId: id, resourceId, ...(memberGroupId ? { memberGroupId } : {}) },
  };
}

export function createAccess(db: Database, options: AccessOptions = {}) {
  // Every write rechecks the actor's role inside an immediate transaction.
  async function write<T>(actorId: string, run: (tx: WriteTransaction, actor: Group) => Promise<T>) {
    try {
      return await db.transaction(async (tx) => run(tx, await actorGroup(tx, actorId)), { behavior: "immediate" });
    } catch (error) {
      throw uniqueConflict(error);
    }
  }

  async function notifyLost(lost: Entitlement[]) {
    if (!lost.length || !options.onAccessLost) return;
    try {
      await options.onAccessLost(lost);
    } catch (error) {
      log("error", "access.loss_notification_failed", { count: lost.length, error: errorDetails(error) });
    }
  }

  // A preview makes the change, measures it, and rolls the transaction back.
  async function changeAccess<T>(
    actorId: string,
    dryRun: boolean,
    plan: (tx: WriteTransaction, actor: Group) => Promise<Change<T>>,
  ) {
    let committed;
    try {
      committed = await write(actorId, async (tx, actor) => {
        const { scope, apply } = await plan(tx, actor);
        if (!apply && !dryRun) {
          return { value: undefined, lost: [], summary: await summarize(tx, actor, { gained: [], lost: [] }) };
        }
        const before = await entitlements(tx, scope);
        const value = await apply?.();
        const changes = entitlementChanges(before, await entitlements(tx, scope));
        const summary = await summarize(tx, actor, changes);
        if (dryRun) throw new Preview(summary);
        return { value, lost: changes.lost, summary };
      });
    } catch (error) {
      if (error instanceof Preview) return { preview: error.result, value: undefined, changes: undefined };
      throw error;
    }
    await notifyLost(committed.lost);
    return { preview: undefined, value: committed.value, changes: committed.summary };
  }

  async function countAccounts(actorId: string, condition: SQL) {
    const actor = await actorGroup(db, actorId);
    const row = await db.select({ total: count() }).from(user)
      .where(and(condition, actor === "owner" ? undefined : ne(user.group, "owner"))).get();
    return row!.total;
  }

  async function ensureNameAvailable(tx: WriteTransaction, name: string, id?: string) {
    const existing = await tx.select({ id: memberGroup.id }).from(memberGroup).where(eq(memberGroup.name, name)).get();
    if (existing && existing.id !== id) throw conflict("name_in_use", "Name is already in use.");
  }

  async function changeMembership(actorId: string, memberGroupId: string, userId: string, join: boolean, dryRun: boolean) {
    return changeAccess(actorId, dryRun, async (tx, actor) => {
      await findMemberGroup(tx, memberGroupId);
      await findUser(tx, actor, userId);
      const membership = and(
        eq(memberGroupMembership.memberGroupId, memberGroupId), eq(memberGroupMembership.userId, userId),
      );
      const joined = Boolean(await tx.select({ userId: memberGroupMembership.userId })
        .from(memberGroupMembership).where(membership).get());
      return {
        scope: { userId },
        apply: joined === join ? undefined : async () => {
          if (join) await tx.insert(memberGroupMembership).values({ memberGroupId, userId, createdAt: new Date() });
          else await tx.delete(memberGroupMembership).where(membership);
          await record(tx, {
            type: join ? "member_group_joined" : "member_group_left", actorId, accountId: userId,
            targetType: "member_group", targetId: memberGroupId, details: { memberGroupId },
          });
        },
      };
    });
  }

  return {
    /** The only audience an API resource may have, when the operator configured one. */
    mcpResource: options.mcpResource,

    async listResources(actorId: string) {
      await actorGroup(db, actorId);
      return db.select(resourceFields).from(accessResource).orderBy(asc(accessResource.key));
    },

    async getResource(actorId: string, id: string) {
      await actorGroup(db, actorId);
      return findResource(db, id);
    },

    async createResource(actorId: string, input: z.infer<typeof resourceInput>) {
      const audience = input.type === "api" ? input.audience : null;
      return write(actorId, async (tx) => {
        if (audience !== null && audience !== options.mcpResource) {
          throw new IdentityError(400, "invalid_input", "Audience must be the configured MCP resource URL.");
        }
        const taken = async (where: SQL) =>
          Boolean(await tx.select({ id: accessResource.id }).from(accessResource).where(where).get());
        if (await taken(eq(accessResource.key, input.key))) throw conflict("key_in_use", "Key is already in use.");
        if (audience !== null && await taken(eq(accessResource.audience, audience))) {
          throw conflict("audience_in_use", "Audience is already in use.");
        }
        const now = new Date();
        const [created] = await tx.insert(accessResource).values({
          id: randomUUID(), key: input.key, name: input.name, type: input.type,
          url: input.url ?? null, audience, createdAt: now, updatedAt: now,
        }).returning(resourceFields);
        return created;
      });
    },

    async editResource(actorId: string, id: string, changes: z.infer<typeof resourceEditInput>) {
      return write(actorId, async (tx) => {
        await findResource(tx, id);
        const [edited] = await tx.update(accessResource).set({ ...changes, updatedAt: new Date() })
          .where(eq(accessResource.id, id)).returning(resourceFields);
        return edited;
      });
    },

    async removeResource(actorId: string, id: string) {
      await write(actorId, async (tx) => {
        await findResource(tx, id);
        const granted = await tx.select({ id: accessGrant.id }).from(accessGrant)
          .where(eq(accessGrant.resourceId, id)).get();
        const linked = await tx.select({ id: oauthClientAccessResource.clientId }).from(oauthClientAccessResource)
          .where(eq(oauthClientAccessResource.resourceId, id)).get();
        if (granted || linked) throw inUse();
        await tx.delete(accessResource).where(eq(accessResource.id, id));
      });
    },

    async listMemberGroups(actorId: string) {
      await actorGroup(db, actorId);
      return db.select(memberGroupFields).from(memberGroup).orderBy(asc(memberGroup.name));
    },

    async getMemberGroup(actorId: string, id: string) {
      await actorGroup(db, actorId);
      return findMemberGroup(db, id);
    },

    async createMemberGroup(actorId: string, { name }: z.infer<typeof memberGroupInput>) {
      return write(actorId, async (tx) => {
        await ensureNameAvailable(tx, name);
        const now = new Date();
        const [created] = await tx.insert(memberGroup)
          .values({ id: randomUUID(), name, createdAt: now, updatedAt: now }).returning(memberGroupFields);
        return created;
      });
    },

    async editMemberGroup(actorId: string, id: string, { name }: z.infer<typeof memberGroupInput>) {
      return write(actorId, async (tx) => {
        await findMemberGroup(tx, id);
        await ensureNameAvailable(tx, name, id);
        const [edited] = await tx.update(memberGroup).set({ name, updatedAt: new Date() })
          .where(eq(memberGroup.id, id)).returning(memberGroupFields);
        return edited;
      });
    },

    async removeMemberGroup(actorId: string, id: string) {
      await write(actorId, async (tx) => {
        await findMemberGroup(tx, id);
        const member = await tx.select({ id: memberGroupMembership.userId }).from(memberGroupMembership)
          .where(eq(memberGroupMembership.memberGroupId, id)).get();
        const granted = await tx.select({ id: accessGrant.id }).from(accessGrant)
          .where(eq(accessGrant.memberGroupId, id)).get();
        if (member || granted) throw inUse();
        await tx.delete(memberGroup).where(eq(memberGroup.id, id));
      });
    },

    async listMembers(actorId: string, id: string) {
      const actor = await actorGroup(db, actorId);
      await findMemberGroup(db, id);
      const members = await db.select(userFields).from(memberGroupMembership)
        .innerJoin(user, eq(user.id, memberGroupMembership.userId))
        .where(eq(memberGroupMembership.memberGroupId, id))
        .orderBy(asc(user.email));
      return members.filter(({ group }) => actor === "owner" || group !== "owner");
    },

    /** The member groups of each of the accounts, by name. An account without groups, or hidden, has no entry. */
    async membershipsOf(actorId: string, userIds: string[]) {
      const actor = await actorGroup(db, actorId);
      const rows = await db.select({ userId: memberGroupMembership.userId, id: memberGroup.id, name: memberGroup.name })
        .from(memberGroupMembership)
        .innerJoin(memberGroup, eq(memberGroup.id, memberGroupMembership.memberGroupId))
        .innerJoin(user, eq(user.id, memberGroupMembership.userId))
        .where(and(
          // One bound value, however many accounts are asked about.
          sql`${memberGroupMembership.userId} in (select value from json_each(${JSON.stringify(userIds)}))`,
          actor === "owner" ? undefined : ne(user.group, "owner"),
        ))
        .orderBy(asc(memberGroup.name));
      const memberships = new Map<string, { id: string; name: string }[]>();
      for (const { userId, id, name } of rows) {
        const groups = memberships.get(userId);
        if (groups) groups.push({ id, name });
        else memberships.set(userId, [{ id, name }]);
      }
      return memberships;
    },

    /** How many of the accounts the actor can see have access to nothing. */
    accountsWithoutAccess: (actorId: string) => countAccounts(actorId, sql`${user.id} not in ${entitledUserIds}`),

    /** How many of the accounts the actor can see have access to something. */
    accountsWithAccess: (actorId: string) => countAccounts(actorId, sql`${user.id} in ${entitledUserIds}`),

    /** How many accounts the actor cannot see keep a resource or a member group from being deleted. */
    async hiddenBlockers(actorId: string, target: { resourceId: string } | { memberGroupId: string }) {
      if (await actorGroup(db, actorId) === "owner") return 0;
      const [table, column] = "resourceId" in target
        ? [accessGrant, eq(accessGrant.resourceId, target.resourceId)]
        : [memberGroupMembership, eq(memberGroupMembership.memberGroupId, target.memberGroupId)];
      const row = await db.select({ total: count() }).from(table)
        .innerJoin(user, eq(user.id, table.userId)).where(and(column, eq(user.group, "owner"))).get();
      return row!.total;
    },

    addMember: (actorId: string, memberGroupId: string, userId: string, dryRun = false) =>
      changeMembership(actorId, memberGroupId, userId, true, dryRun),

    removeMember: (actorId: string, memberGroupId: string, userId: string, dryRun = false) =>
      changeMembership(actorId, memberGroupId, userId, false, dryRun),

    async listGrants(actorId: string, { resourceId, userId, memberGroupId }: z.infer<typeof grantFilter>) {
      const actor = await actorGroup(db, actorId);
      if (resourceId) await findResource(db, resourceId);
      if (userId) await findUser(db, actor, userId);
      if (memberGroupId) await findMemberGroup(db, memberGroupId);
      const grants = await db.select(grantFields).from(accessGrant)
        .where(and(
          resourceId ? eq(accessGrant.resourceId, resourceId) : undefined,
          userId ? eq(accessGrant.userId, userId) : undefined,
          memberGroupId ? eq(accessGrant.memberGroupId, memberGroupId) : undefined,
        ))
        .orderBy(asc(accessGrant.createdAt), asc(accessGrant.id));
      const hidden = await hiddenAccounts(db, actor);
      return grants.filter((grant) => !grant.userId || !hidden.has(grant.userId));
    },

    async createGrant(actorId: string, input: z.infer<typeof grantInput>, dryRun = false) {
      return changeAccess(actorId, dryRun, async (tx, actor) => {
        const { resourceId, userId = null, memberGroupId = null } = input;
        await findResource(tx, resourceId);
        if (userId) await findUser(tx, actor, userId);
        if (memberGroupId) await findMemberGroup(tx, memberGroupId);
        const target = userId ? eq(accessGrant.userId, userId) : eq(accessGrant.memberGroupId, memberGroupId!);
        if (await tx.select({ id: accessGrant.id }).from(accessGrant)
          .where(and(eq(accessGrant.resourceId, resourceId), target)).get()) throw grantExists();
        return {
          scope: { resourceId },
          apply: async () => {
            const grant = { id: randomUUID(), resourceId, userId, memberGroupId };
            await tx.insert(accessGrant).values({ ...grant, createdAt: new Date() });
            await record(tx, grantEvent("access_granted", actorId, grant));
            return grant;
          },
        };
      });
    },

    async removeGrant(actorId: string, id: string, dryRun = false) {
      return changeAccess(actorId, dryRun, async (tx, actor) => {
        const grant = await tx.select(grantFields).from(accessGrant).where(eq(accessGrant.id, id)).get();
        if (!grant || (grant.userId && (await hiddenAccounts(tx, actor)).has(grant.userId))) throw grantNotFound();
        return {
          scope: { resourceId: grant.resourceId },
          apply: async () => {
            await tx.delete(accessGrant).where(eq(accessGrant.id, id));
            await record(tx, grantEvent("access_revoked", actorId, grant));
          },
        };
      });
    },

    async userAccess(actorId: string, userId: string) {
      const actor = await actorGroup(db, actorId);
      await findUser(db, actor, userId);
      const resources = await db.select({ id: accessResource.id, key: accessResource.key, name: accessResource.name })
        .from(accessResource).orderBy(asc(accessResource.key));
      const direct = await db.select({ grantId: accessGrant.id, resourceId: accessGrant.resourceId })
        .from(accessGrant).where(eq(accessGrant.userId, userId));
      const inherited = await db.select({
        grantId: accessGrant.id, resourceId: accessGrant.resourceId,
        memberGroup: { id: memberGroup.id, name: memberGroup.name },
      }).from(accessGrant)
        .innerJoin(memberGroupMembership, eq(memberGroupMembership.memberGroupId, accessGrant.memberGroupId))
        .innerJoin(memberGroup, eq(memberGroup.id, accessGrant.memberGroupId))
        .where(eq(memberGroupMembership.userId, userId))
        .orderBy(asc(memberGroup.name));
      return resources.map((resource) => {
        const reasons = [
          ...direct.filter((grant) => grant.resourceId === resource.id)
            .map(({ grantId }) => ({ type: "direct" as const, grantId })),
          ...inherited.filter((grant) => grant.resourceId === resource.id)
            .map(({ grantId, memberGroup }) => ({ type: "member_group" as const, grantId, memberGroup })),
        ];
        return { resource, entitled: reasons.length > 0, reasons };
      });
    },
  };
}
