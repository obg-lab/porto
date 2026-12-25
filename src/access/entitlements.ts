import { and, asc, eq, or, sql, type SQL } from "drizzle-orm";
import type { Database, WriteTransaction } from "../identity/database";
import { accessGrant, accessResource, memberGroupMembership, oauthClientAccessResource } from "./schema";

type DbReader = Database | WriteTransaction;
export type Entitlement = { userId: string; resourceId: string };

// An account is entitled to a resource when a grant names it or one of its member groups.
const memberships = eq(memberGroupMembership.memberGroupId, accessGrant.memberGroupId);
const appliesTo = (userId: string) => or(eq(accessGrant.userId, userId), eq(memberGroupMembership.userId, userId));

/** Keys of the resources linked to the client that the account can use, in a stable order. */
export async function entitledResourceKeys(db: DbReader, userId: string, clientId: string) {
  const rows = await db.selectDistinct({ key: accessResource.key }).from(accessGrant)
    .innerJoin(accessResource, eq(accessResource.id, accessGrant.resourceId))
    .innerJoin(oauthClientAccessResource, eq(oauthClientAccessResource.resourceId, accessResource.id))
    .leftJoin(memberGroupMembership, memberships)
    .where(and(eq(oauthClientAccessResource.clientId, clientId), appliesTo(userId)))
    .orderBy(asc(accessResource.key));
  return rows.map(({ key }) => key);
}

/** Whether the account can use the API identified by this exact audience. */
export async function isEntitledToAudience(db: DbReader, userId: string, audience: string) {
  const row = await db.select({ id: accessGrant.id }).from(accessGrant)
    .innerJoin(accessResource, eq(accessResource.id, accessGrant.resourceId))
    .leftJoin(memberGroupMembership, memberships)
    .where(and(eq(accessResource.type, "api"), eq(accessResource.audience, audience), appliesTo(userId)))
    .get();
  return Boolean(row);
}

/** Distinct account and resource pairs, optionally limited to an account or a resource. */
export async function entitlements(db: DbReader, filter: Partial<Entitlement> = {}): Promise<Entitlement[]> {
  const resource: SQL | undefined = filter.resourceId ? eq(accessGrant.resourceId, filter.resourceId) : undefined;
  const rows = await db.select({
    resourceId: accessGrant.resourceId, direct: accessGrant.userId, member: memberGroupMembership.userId,
  }).from(accessGrant)
    .leftJoin(memberGroupMembership, memberships)
    .where(and(resource, filter.userId ? appliesTo(filter.userId) : undefined));
  const pairs = new Map<string, Entitlement>();
  for (const { resourceId, direct, member } of rows) {
    const userId = direct ?? member;
    if (userId) pairs.set(`${userId}\n${resourceId}`, { userId, resourceId });
  }
  return [...pairs.values()];
}

// Subqueries for "which accounts", evaluated by the database however many there are.
export const entitledUserIds = sql`(select user_id from access_grant where user_id is not null
  union select m.user_id from member_group_membership m join access_grant g on g.member_group_id = m.member_group_id)`;
export const directGrantUserIds = (resourceId: string) =>
  sql`(select user_id from access_grant where resource_id = ${resourceId} and user_id is not null)`;

export function entitlementChanges(before: Entitlement[], after: Entitlement[]) {
  const id = ({ userId, resourceId }: Entitlement) => `${userId}\n${resourceId}`;
  const had = new Set(before.map(id));
  const has = new Set(after.map(id));
  return {
    gained: after.filter((entry) => !had.has(id(entry))),
    lost: before.filter((entry) => !has.has(id(entry))),
  };
}
