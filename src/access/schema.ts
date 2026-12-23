import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { oauthClient } from "../identity/federation-schema";
import { user } from "../identity/schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export const resourceTypes = ["application", "api"] as const;

export const accessResource = sqliteTable("access_resource", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  type: text("type", { enum: resourceTypes }).notNull(),
  url: text("url"),
  audience: text("audience").unique(),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
}, (table) => [
  check("access_resource_type_valid", sql`${table.type} in ('application', 'api')`),
  check("access_resource_audience_valid", sql`(${table.type} = 'api') = (${table.audience} is not null)`),
]);

export const memberGroup = sqliteTable("member_group", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});

export const memberGroupMembership = sqliteTable("member_group_membership", {
  memberGroupId: text("member_group_id").notNull().references(() => memberGroup.id),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.memberGroupId, table.userId] }),
  index("member_group_membership_user_idx").on(table.userId),
]);

// A grant targets exactly one account or one member group.
export const accessGrant = sqliteTable("access_grant", {
  id: text("id").primaryKey(),
  resourceId: text("resource_id").notNull().references(() => accessResource.id),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  memberGroupId: text("member_group_id").references(() => memberGroup.id),
  createdAt: timestamp("created_at").notNull(),
}, (table) => [
  check("access_grant_one_target", sql`(${table.userId} is null) <> (${table.memberGroupId} is null)`),
  uniqueIndex("access_grant_user_unique").on(table.resourceId, table.userId),
  uniqueIndex("access_grant_member_group_unique").on(table.resourceId, table.memberGroupId),
  index("access_grant_user_idx").on(table.userId),
  index("access_grant_member_group_idx").on(table.memberGroupId),
]);

// Which resources' entitlements a client may receive.
export const oauthClientAccessResource = sqliteTable("oauth_client_access_resource", {
  clientId: text("client_id").notNull().references(() => oauthClient.clientId, { onDelete: "cascade" }),
  resourceId: text("resource_id").notNull().references(() => accessResource.id),
}, (table) => [
  primaryKey({ columns: [table.clientId, table.resourceId] }),
  index("oauth_client_access_resource_resource_idx").on(table.resourceId),
]);
