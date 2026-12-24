import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { groups } from "./groups";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
  group: text("group", { enum: groups }).notNull().default("member"),
  // Spec 005: administrative tokens issued up to this time are rejected. Better Auth does not know the column.
  passwordChangedAt: timestamp("password_changed_at"),
}, (table) => [
  check("user_group_valid", sql`${table.group} in ('owner', 'community_admin', 'member')`),
  index("user_group_idx").on(table.group),
]);

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
}, (table) => [
  index("account_user_idx").on(table.userId),
  uniqueIndex("account_provider_id_unique").on(table.providerId, table.accountId),
]);

export const authEvents = sqliteTable("auth_events", {
  id: text("id").primaryKey(),
  occurredAt: timestamp("occurred_at").notNull(),
  type: text("type", {
    enum: [
      "porto_sign_in", "federated_sign_in", "admin_sign_in", "porto_sign_out", "client_sign_out",
      "access_granted", "access_revoked", "member_group_joined", "member_group_left",
      "client_registered", "client_updated", "client_disabled", "client_enabled", "client_secret_replaced", "client_deleted",
      "mfa_enabled", "mfa_replaced", "mfa_disabled", "mfa_reset",
      "mfa_recovery_code_used", "mfa_recovery_codes_created", "mfa_failed", "mfa_locked",
      "invitation_sent", "invitation_canceled", "invitation_accepted", "email_verified", "email_changed",
      "password_reset_requested", "password_reset", "password_changed",
    ],
  }).notNull(),
  source: text("source", { enum: ["sso", "admin_api"] }).notNull(),
  outcome: text("outcome", { enum: ["success", "failure", "pending"] }).notNull(),
  accountId: text("account_id"),
  sessionId: text("session_id"),
  clientId: text("client_id"),
  // The administrator who made a change, and what changed. Unset for sign-in and sign-out events.
  actorId: text("actor_id"),
  targetType: text("target_type", { enum: ["resource", "member_group", "client"] }),
  targetId: text("target_id"),
  details: text("details", { mode: "json" }).$type<Record<string, string>>(),
}, (table) => [
  index("auth_events_session_idx").on(table.sessionId, table.type),
  // The history reads newest first, alone or for one account, actor, client, or type.
  index("auth_events_time_idx").on(table.occurredAt, table.id),
  index("auth_events_account_idx").on(table.accountId, table.occurredAt, table.id),
  index("auth_events_actor_idx").on(table.actorId, table.occurredAt, table.id),
  index("auth_events_client_idx").on(table.clientId, table.occurredAt, table.id),
  index("auth_events_type_idx").on(table.type, table.occurredAt, table.id),
]);

const owner = () => text("user_id").notNull().references(() => user.id, { onDelete: "cascade" });

// Spec 009. One row for each account with a second factor. A replacement keeps `id`; a new enrollment
// after a removal or reset gets another, which rejects the administrative tokens issued before.
export const mfaFactor = sqliteTable("mfa_factor", {
  userId: owner().primaryKey(),
  id: text("id").notNull(),
  secret: text("secret").notNull(),
  lastUsedStep: integer("last_used_step").notNull(),
  createdAt: timestamp("created_at").notNull(),
});

// A secret that waits for its first code, bound to the browser session that asked for it.
export const mfaSetup = sqliteTable("mfa_setup", {
  userId: owner().primaryKey(),
  sessionId: text("session_id").notNull(),
  secret: text("secret").notNull(),
  replaces: integer("replaces", { mode: "boolean" }).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const mfaRecoveryCode = sqliteTable("mfa_recovery_code", {
  id: text("id").primaryKey(),
  userId: owner(),
  hash: text("hash").notNull(),
}, (table) => [
  uniqueIndex("mfa_recovery_code_unique").on(table.userId, table.hash),
]);

// Wrong codes of the last 15 minutes and the block they cause, shared by every instance.
export const mfaFailure = sqliteTable("mfa_failure", {
  id: text("id").primaryKey(),
  userId: owner(),
  occurredAt: timestamp("occurred_at").notNull(),
}, (table) => [
  index("mfa_failure_user_idx").on(table.userId, table.occurredAt),
]);

export const mfaLock = sqliteTable("mfa_lock", {
  userId: owner().primaryKey(),
  lockedUntil: timestamp("locked_until").notNull(),
});

// A sign-in whose password was accepted and whose second factor is pending. It is not a session.
export const mfaChallenge = sqliteTable("mfa_challenge", {
  // The hash of the token in the browser cookie.
  id: text("id").primaryKey(),
  userId: owner(),
  expiresAt: timestamp("expires_at").notNull(),
  failures: integer("failures").notNull().default(0),
  oauthQuery: text("oauth_query"),
  returnTo: text("return_to"),
}, (table) => [
  index("mfa_challenge_user_idx").on(table.userId),
]);

// Spec 005. An invitation outlives its links: a resend issues another one.
export const invitation = sqliteTable("invitation", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  group: text("group", { enum: groups }).notNull(),
  // Whose right to grant the role is checked again at acceptance. Kept when the account is deleted.
  inviterId: text("inviter_id").notNull(),
  // The link of the last send, and what became of it.
  deliveryId: text("delivery_id").notNull(),
  delivery: text("delivery", { enum: ["sent", "failed"] }).notNull(),
  createdAt: timestamp("created_at").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  acceptedAt: timestamp("accepted_at"),
  canceledAt: timestamp("canceled_at"),
}, (table) => [
  index("invitation_email_idx").on(table.email),
  index("invitation_created_idx").on(table.createdAt, table.id),
]);

// A live emailed link. Using, replacing or canceling it deletes the row.
export const accountLink = sqliteTable("account_link", {
  id: text("id").primaryKey(),
  purpose: text("purpose", { enum: ["invitation", "email_verification", "password_recovery"] }).notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
  invitationId: text("invitation_id").references(() => invitation.id, { onDelete: "cascade" }),
  // The address the link was sent to, for a link about an account. It stops working if the address changes.
  email: text("email"),
  // Where a password recovery returns to, validated when it was requested.
  returnTo: text("return_to"),
  expiresAt: timestamp("expires_at").notNull(),
}, (table) => [
  index("account_link_user_idx").on(table.userId, table.purpose),
  index("account_link_invitation_idx").on(table.invitationId),
]);

// What the limits of Spec 005 count, shared by every instance. Rows older than their window are deleted.
export const accountAttempt = sqliteTable("account_attempt", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["invitation_email", "recovery_email", "verification_email", "wrong_password"] }).notNull(),
  subject: text("subject").notNull(),
  occurredAt: timestamp("occurred_at").notNull(),
}, (table) => [
  index("account_attempt_idx").on(table.kind, table.subject, table.occurredAt),
]);
