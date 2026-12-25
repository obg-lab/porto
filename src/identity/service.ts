import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, asc, eq, gt, ne, or, sql } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import type { Database, WriteTransaction } from "./database";
import type { Group } from "./groups";
import { account, mfaSetup, user } from "./schema";
import { session as sessions } from "./federation-schema";
import { createFactors, type Proof, recordMfaEvent, type Source } from "../mfa/factors";
import { directGrantUserIds, entitledUserIds, entitlements } from "../access/entitlements";
import { memberGroupMembership } from "../access/schema";
import { recordAuthEvent } from "./audit";
import { decodeCursor, encodeCursor } from "../cursor";
import { recordAccountEvent } from "../accounts/events";
import { dropLinks } from "../accounts/links";
import { betterAuthLogger, errorDetails, log } from "../logging";
import { hashPassword, verifyPassword } from "./password";

export type AuthConfig = { baseURL: string; secret: string; ttl: number };
type Credentials = { name: string; email: string; password: string };
type DbReader = Database | WriteTransaction;
const audience = "porto-admin";
// Written out: in RETURNING, an unqualified `id` would name a column of the subquery's table.
const mfaEnabled = sql<boolean>`exists (select 1 from "mfa_factor" where "mfa_factor"."user_id" = "user"."id")`.mapWith(Boolean);
const publicFields = { id: user.id, name: user.name, email: user.email, group: user.group, mfaEnabled };
const cursorValue = z.tuple([z.string(), z.string()]);

export type UserFilters = {
  q?: string; group?: Group; memberGroupId?: string; resourceId?: string; limit?: number; cursor?: string;
  // Used by the panel only; the REST list does not accept them.
  access?: "none"; directResourceId?: string;
};
// Runs before an account is deleted and returns the work to do once the deletion is committed.
type RemovalHook = (tx: WriteTransaction, userId: string) => Promise<() => Promise<void>>;

function readCursor(cursor: string) {
  try {
    return cursorValue.parse(decodeCursor(cursor));
  } catch {
    throw new IdentityError(400, "invalid_input", "Invalid cursor.");
  }
}

// Ends the account's browser sessions and returns how to tell the connected clients, once committed.
type SessionEndHook = RemovalHook;

// LIKE, with the wildcards in the search text matched literally.
const contains = (column: typeof user.name | typeof user.email, text: string) =>
  sql`${column} like ${`%${text.replace(/[\\%_]/g, "\\$&")}%`} escape '\\'`;

export class IdentityError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly headers?: Record<string, string>) {
    super(message);
  }
}

const invalidCredentials = () => new IdentityError(401, "invalid_credentials", "Invalid credentials.");
const mfaSetupRequired = () => new IdentityError(403, "mfa_setup_required", "Set up a second factor in the browser first.");
const unauthorized = () => new IdentityError(401, "unauthorized", "A valid Bearer token is required.");
const forbidden = () => new IdentityError(403, "forbidden", "Operation not allowed.");
const notFound = () => new IdentityError(404, "user_not_found", "User not found.");

async function hasOwner(db: DbReader) {
  return Boolean(await db.select({ id: user.id }).from(user).where(eq(user.group, "owner")).get());
}

export async function insertUser(
  tx: WriteTransaction, profile: Omit<Credentials, "password">, group: Group, hash: string, emailVerified = false,
) {
  const id = randomUUID();
  const now = new Date();
  const [created] = await tx.insert(user).values({
    ...profile, id, group, emailVerified, createdAt: now, updatedAt: now,
  }).returning(publicFields);
  await tx.insert(account).values({
    id: randomUUID(), userId: id, accountId: id, providerId: "credential",
    password: hash, createdAt: now, updatedAt: now,
  });
  return created;
}

export async function actorGroup(db: DbReader, id: string) {
  const actor = await db.select({ group: user.group }).from(user).where(eq(user.id, id)).get();
  if (!actor) throw unauthorized();
  if (actor.group === "member") {
    log("warn", "auth.admin_role_rejected", { reason: "not_administrator" });
    throw forbidden();
  }
  log("debug", "auth.admin_role_allowed", { group: actor.group });
  return actor.group;
}

async function targetUser(db: DbReader, id: string) {
  const target = await db.select(publicFields).from(user).where(eq(user.id, id)).get();
  if (!target) throw notFound();
  return target;
}

async function ensureEmailAvailable(tx: WriteTransaction, email: string, id?: string) {
  const existing = await tx.select({ id: user.id }).from(user).where(eq(user.email, email)).get();
  if (existing && existing.id !== id) {
    throw new IdentityError(409, "email_in_use", "Email is already in use.");
  }
}

async function protectLastOwner(tx: WriteTransaction, id: string) {
  const remaining = await tx.select({ id: user.id }).from(user)
    .where(and(eq(user.group, "owner"), ne(user.id, id))).get();
  if (!remaining) throw new IdentityError(409, "last_owner", "At least one owner must remain.");
}

export function createIdentity(
  db: Database, config: AuthConfig,
  hooks: {
    onRemove?: RemovalHook; onSessionEnd?: SessionEndHook;
    /** Called, once committed, with the previous address of an account, if that address was verified. */
    onEmailChanged?: (previousEmail: string) => Promise<void>;
  } = {},
) {
  const factors = createFactors(db, config.secret);
  const endSessions: SessionEndHook = hooks.onSessionEnd ?? (async (tx, userId) => {
    await tx.delete(sessions).where(eq(sessions.userId, userId));
    return async () => {};
  });

  // Removes the second factor with all its effects. Without one, only a setup in progress is dropped.
  async function dropSecondFactor(tx: WriteTransaction, userId: string, by: { actorId?: string; source: Source; details?: Record<string, string> }) {
    if (!(await factors.enabled(tx, userId))) {
      await tx.delete(mfaSetup).where(eq(mfaSetup.userId, userId));
      return undefined;
    }
    const afterCommit = await endSessions(tx, userId);
    await factors.clear(tx, userId);
    await recordMfaEvent(tx, "mfa_reset", { accountId: userId, ...by });
    return afterCommit;
  }

  const auth = betterAuth({
    baseURL: config.baseURL,
    secret: config.secret,
    logger: betterAuthLogger,
    database: drizzleAdapter(db, { provider: "sqlite", schema: { user, account } }),
    emailAndPassword: {
      enabled: true, disableSignUp: true, minPasswordLength: 12,
      password: { hash: hashPassword, verify: verifyPassword },
    },
  });
  const key = new TextEncoder().encode(config.secret);

  // The administrative API checks the password itself, so it applies the second factor rules too.
  async function secondFactor(userId: string, proof: Proof) {
    if (!(await factors.enabled(db, userId))) throw mfaSetupRequired();
    if (proof.code === undefined && proof.recoveryCode === undefined) {
      throw new IdentityError(401, "mfa_required", "Send the code from the authenticator app or a recovery code.");
    }
    const result = await factors.verify(userId, proof, "admin_api");
    if (result.status === "ok") return result.factorId;
    if (result.status === "locked") {
      throw new IdentityError(429, "mfa_locked", "Too many wrong codes. Try again later.",
        { "Retry-After": String(result.retryAfterSeconds) });
    }
    if (result.status === "not_enabled") throw mfaSetupRequired();
    throw new IdentityError(401, "invalid_mfa_code", "The code is wrong, expired, or already used.");
  }

  return {
    async seed(loadCredentials: () => Credentials) {
      if (await hasOwner(db)) {
        log("info", "database.seed_skipped", { reason: "owner_exists" });
        return false;
      }
      const { password, ...profile } = loadCredentials();
      const context = await auth.$context;
      const hash = await context.password.hash(password);
      const seeded = await db.transaction(async (tx) => {
        if (await hasOwner(tx)) return false;
        await insertUser(tx, profile, "owner", hash);
        return true;
      }, { behavior: "immediate" });
      log("info", "database.seed_completed", { seeded });
      return seeded;
    },

    // Use Better Auth's credential store and password verifier, not its session endpoints.
    async login(email: string, password: string, proof: Proof = {}) {
      log("debug", "auth.admin_credentials_check");
      // Taken before the password is read, and to the millisecond: a token issued with a password that
      // changes meanwhile is older than the change.
      const issuedAt = Date.now();
      const context = await auth.$context;
      const record = await context.internalAdapter.findUserByEmail(email, { includeAccounts: true });
      const hash = record?.accounts.find((entry) => entry.providerId === "credential")?.password;
      log("debug", "auth.admin_account_resolved", {
        accountFound: Boolean(record), credentialFound: Boolean(hash),
      });
      const audit = (outcome: "success" | "failure") =>
        recordAuthEvent(db, { type: "admin_sign_in", source: "admin_api", outcome, accountId: record?.user.id });
      let factorId: string;
      try {
        if (!record || !hash) {
          await context.password.hash(password);
          log("warn", "auth.admin_sign_in_rejected", {
            reason: "invalid_credentials", accountFound: Boolean(record), credentialFound: Boolean(hash),
          });
          throw invalidCredentials();
        }
        if (!(await context.password.verify({ hash, password }))) {
          log("warn", "auth.admin_sign_in_rejected", {
            reason: "invalid_credentials", accountFound: true, credentialFound: true,
          });
          throw invalidCredentials();
        }
        await actorGroup(db, record.user.id);
        factorId = await secondFactor(record.user.id, proof);
      } catch (error) {
        if (error instanceof IdentityError) {
          try {
            await audit("failure");
          } catch (auditError) {
            log("error", "auth.audit_failed", {
              error: errorDetails(auditError), signInError: errorDetails(error),
            });
            throw auditError;
          }
        }
        throw error;
      }

      // The claim names the factor, so a reset rejects the tokens issued before it.
      const accessToken = await new SignJWT({ mfa: factorId })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(record.user.id)
        .setIssuer(config.baseURL)
        .setAudience(audience)
        .setIssuedAt(issuedAt / 1000)
        .setExpirationTime(Math.floor(Date.now() / 1000) + config.ttl)
        .sign(key);
      try {
        await audit("success");
      } catch (error) {
        log("error", "auth.audit_failed", { error: errorDetails(error) });
        throw error;
      }
      log("info", "auth.admin_signed_in");
      return { accessToken, tokenType: "Bearer", expiresIn: config.ttl };
    },

    async authenticate(authorization: string | null) {
      log("debug", "auth.admin_token_check");
      const token = authorization?.match(/^Bearer (\S+)$/i)?.[1];
      if (!token) throw unauthorized();
      let subject: string | undefined;
      let factor: unknown;
      let issuedAt = 0;
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["HS256"], typ: "JWT", issuer: config.baseURL, audience,
          requiredClaims: ["sub", "iat", "exp"],
        });
        subject = payload.sub;
        factor = payload.mfa;
        issuedAt = Math.round(payload.iat! * 1000);
      } catch {
        log("debug", "auth.admin_token_rejected", { reason: "invalid_token" });
        throw unauthorized();
      }
      if (!subject) {
        log("debug", "auth.admin_token_rejected", { reason: "missing_subject" });
        throw unauthorized();
      }
      if (typeof factor !== "string" || (await factors.enabled(db, subject))?.id !== factor) {
        log("debug", "auth.admin_token_rejected", { reason: "second_factor" });
        throw unauthorized();
      }
      const changed = await db.select({ at: user.passwordChangedAt }).from(user).where(eq(user.id, subject)).get();
      if (changed?.at && issuedAt <= changed.at.getTime()) {
        log("debug", "auth.admin_token_rejected", { reason: "password_changed" });
        throw unauthorized();
      }
      log("debug", "auth.admin_token_verified");
      return subject;
    },

    /** Spec 009 reset: an owner for any other account, a community_admin only for members. */
    async resetMfa(actorId: string, targetId: string) {
      const afterCommit = await db.transaction(async (tx) => {
        const group = await actorGroup(tx, actorId);
        if (actorId === targetId) {
          throw new IdentityError(403, "self_mfa_reset", "You cannot reset your own second factor.");
        }
        const target = await targetUser(tx, targetId);
        if (group !== "owner" && target.group === "owner") throw notFound();
        if (group !== "owner" && target.group !== "member") throw forbidden();
        return dropSecondFactor(tx, targetId, { actorId, source: "admin_api" });
      }, { behavior: "immediate" });
      log("info", "auth.admin_mfa_reset");
      await afterCommit?.();
    },

    /** For an owner who lost the device and the recovery codes. The caller has database access. */
    async resetOwnerMfa(email: string) {
      const { result, afterCommit } = await db.transaction(async (tx) => {
        const owner = await tx.select({ id: user.id }).from(user)
          .where(and(eq(user.email, email.trim().toLowerCase()), eq(user.group, "owner"))).get();
        if (!owner) return { result: "not_an_owner" as const };
        const afterCommit = await dropSecondFactor(tx, owner.id, { source: "admin_api", details: { via: "operator" } });
        return { result: afterCommit ? "reset" as const : "not_enabled" as const, afterCommit };
      }, { behavior: "immediate" });
      await afterCommit?.();
      return result;
    },

    async list(actorId: string, filters: UserFilters = {}) {
      const { q, group, memberGroupId, resourceId, access, directResourceId, limit = 50, cursor } = filters;
      const actor = await actorGroup(db, actorId);
      const after = cursor === undefined ? undefined : readCursor(cursor);
      const entitled = resourceId === undefined ? undefined
        : (await entitlements(db, { resourceId })).map((entry) => entry.userId);
      const rows = await db.select(publicFields).from(user).where(and(
        actor === "owner" ? undefined : ne(user.group, "owner"),
        q ? or(contains(user.name, q), contains(user.email, q)) : undefined,
        group ? eq(user.group, group) : undefined,
        memberGroupId === undefined ? undefined : sql`${user.id} in (${db.select({ id: memberGroupMembership.userId })
          .from(memberGroupMembership).where(eq(memberGroupMembership.memberGroupId, memberGroupId))})`,
        // One bound value, however many accounts are entitled.
        entitled ? sql`${user.id} in (select value from json_each(${JSON.stringify(entitled)}))` : undefined,
        access === "none" ? sql`${user.id} not in ${entitledUserIds}` : undefined,
        directResourceId === undefined ? undefined : sql`${user.id} in ${directGrantUserIds(directResourceId)}`,
        after ? or(gt(user.email, after[0]), and(eq(user.email, after[0]), gt(user.id, after[1]))) : undefined,
      )).orderBy(asc(user.email), asc(user.id)).limit(limit + 1);
      const users = rows.slice(0, limit);
      log("debug", "auth.admin_users_listed", { count: users.length });
      return { users, nextCursor: rows.length > limit ? encodeCursor([users[users.length - 1].email, users[users.length - 1].id]) : null };
    },

    async get(actorId: string, targetId: string) {
      const group = await actorGroup(db, actorId);
      const target = await targetUser(db, targetId);
      if (group !== "owner" && target.group === "owner") throw notFound();
      log("debug", "auth.admin_user_read");
      return target;
    },

    async create(actorId: string, { password, group, ...profile }: Credentials & { group: Group }) {
      const actor = await actorGroup(db, actorId);
      if (group === "owner" && actor !== "owner") throw forbidden();
      const hash = await (await auth.$context).password.hash(password);
      const created = await db.transaction(async (tx) => {
        const currentActor = await actorGroup(tx, actorId);
        if (group === "owner" && currentActor !== "owner") throw forbidden();
        await ensureEmailAvailable(tx, profile.email);
        return insertUser(tx, profile, group, hash);
      }, { behavior: "immediate" });
      log("info", "auth.admin_user_created", { group });
      return created;
    },

    async edit(actorId: string, targetId: string, changes: { name?: string; email?: string; group?: Group }) {
      const { updated, previousEmail } = await db.transaction(async (tx) => {
        const group = await actorGroup(tx, actorId);
        const target = await targetUser(tx, targetId);
        if (target.group === "owner" && (group !== "owner" || actorId === targetId)) throw forbidden();
        if (changes.group === "owner" && group !== "owner") throw forbidden();
        if (target.group === "owner" && changes.group && changes.group !== "owner") {
          await protectLastOwner(tx, targetId);
        }
        if (changes.email !== undefined) await ensureEmailAvailable(tx, changes.email, targetId);
        const moved = changes.email !== undefined && changes.email !== target.email;
        let previousEmail: string | undefined;
        if (moved) {
          const before = await tx.select({ verified: user.emailVerified }).from(user).where(eq(user.id, targetId)).get();
          if (before?.verified) previousEmail = target.email;
          // Links sent to the previous address stop working.
          await dropLinks(tx, { userId: targetId });
          await recordAccountEvent(tx, "email_changed", { accountId: targetId, actorId, source: "admin_api" });
        }
        const [edited] = await tx.update(user)
          .set({ ...changes, ...(moved ? { emailVerified: false } : {}), updatedAt: new Date() })
          .where(eq(user.id, targetId)).returning(publicFields);
        return { updated: edited, previousEmail };
      }, { behavior: "immediate" });
      log("info", "auth.admin_user_updated", { changedFields: Object.keys(changes).join(",") });
      if (previousEmail) await hooks.onEmailChanged?.(previousEmail);
      return updated;
    },

    async remove(actorId: string, targetId: string) {
      const { target, afterCommit } = await db.transaction(async (tx) => {
        const group = await actorGroup(tx, actorId);
        if (actorId === targetId) {
          throw new IdentityError(403, "self_delete", "You cannot delete your own account.");
        }
        const current = await targetUser(tx, targetId);
        if (current.group === "owner") {
          if (group !== "owner") throw forbidden();
          await protectLastOwner(tx, targetId);
        }
        // Sessions and sign-in links disappear with the account.
        const afterCommit = await hooks.onRemove?.(tx, targetId);
        await tx.delete(user).where(eq(user.id, targetId));
        return { target: current, afterCommit };
      }, { behavior: "immediate" });
      log("info", "auth.admin_user_deleted", { group: target.group });
      await afterCommit?.();
    },
  };
}
