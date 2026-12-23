import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, asc, eq, gt, ne, or, sql } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import type { Database, WriteTransaction } from "./database";
import type { Group } from "./groups";
import { account, user } from "./schema";
import { entitlements } from "../access/entitlements";
import { memberGroupMembership } from "../access/schema";
import { recordAuthEvent } from "./audit";
import { betterAuthLogger, errorDetails, log } from "../logging";
import { hashPassword, verifyPassword } from "./password";

export type AuthConfig = { baseURL: string; secret: string; ttl: number };
type Credentials = { name: string; email: string; password: string };
type DbReader = Database | WriteTransaction;
const audience = "porto-admin";
const publicFields = { id: user.id, name: user.name, email: user.email, group: user.group };
const cursorValue = z.tuple([z.string(), z.string()]);

export type UserFilters = {
  q?: string; group?: Group; memberGroupId?: string; resourceId?: string; limit?: number; cursor?: string;
};
// Runs before an account is deleted and returns the work to do once the deletion is committed.
type RemovalHook = (tx: WriteTransaction, userId: string) => Promise<() => Promise<void>>;

const encodeCursor = ({ email, id }: { email: string; id: string }) =>
  Buffer.from(JSON.stringify([email, id])).toString("base64url");

function decodeCursor(cursor: string) {
  try {
    return cursorValue.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
  } catch {
    throw new IdentityError(400, "invalid_input", "Invalid cursor.");
  }
}

// LIKE, with the wildcards in the search text matched literally.
const contains = (column: typeof user.name | typeof user.email, text: string) =>
  sql`${column} like ${`%${text.replace(/[\\%_]/g, "\\$&")}%`} escape '\\'`;

export class IdentityError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const invalidCredentials = () => new IdentityError(401, "invalid_credentials", "Invalid credentials.");
const unauthorized = () => new IdentityError(401, "unauthorized", "A valid Bearer token is required.");
const forbidden = () => new IdentityError(403, "forbidden", "Operation not allowed.");
const notFound = () => new IdentityError(404, "user_not_found", "User not found.");

async function hasOwner(db: DbReader) {
  return Boolean(await db.select({ id: user.id }).from(user).where(eq(user.group, "owner")).get());
}

async function insertUser(tx: WriteTransaction, profile: Omit<Credentials, "password">, group: Group, hash: string) {
  const id = randomUUID();
  const now = new Date();
  const [created] = await tx.insert(user).values({
    ...profile, id, group, createdAt: now, updatedAt: now,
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

export function createIdentity(db: Database, config: AuthConfig, hooks: { onRemove?: RemovalHook } = {}) {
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
    async login(email: string, password: string) {
      log("debug", "auth.admin_credentials_check");
      const context = await auth.$context;
      const record = await context.internalAdapter.findUserByEmail(email, { includeAccounts: true });
      const hash = record?.accounts.find((entry) => entry.providerId === "credential")?.password;
      log("debug", "auth.admin_account_resolved", {
        accountFound: Boolean(record), credentialFound: Boolean(hash),
      });
      const audit = (outcome: "success" | "failure") =>
        recordAuthEvent(db, { type: "admin_sign_in", source: "admin_api", outcome, accountId: record?.user.id });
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

      const accessToken = await new SignJWT({})
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(record.user.id)
        .setIssuer(config.baseURL)
        .setAudience(audience)
        .setIssuedAt()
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
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["HS256"], typ: "JWT", issuer: config.baseURL, audience,
          requiredClaims: ["sub", "iat", "exp"],
        });
        if (payload.sub) {
          log("debug", "auth.admin_token_verified");
          return payload.sub;
        }
      } catch {
        log("debug", "auth.admin_token_rejected", { reason: "invalid_token" });
        throw unauthorized();
      }
      log("debug", "auth.admin_token_rejected", { reason: "missing_subject" });
      throw unauthorized();
    },

    async list(actorId: string, { q, group, memberGroupId, resourceId, limit = 50, cursor }: UserFilters = {}) {
      const actor = await actorGroup(db, actorId);
      const after = cursor === undefined ? undefined : decodeCursor(cursor);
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
        after ? or(gt(user.email, after[0]), and(eq(user.email, after[0]), gt(user.id, after[1]))) : undefined,
      )).orderBy(asc(user.email), asc(user.id)).limit(limit + 1);
      const users = rows.slice(0, limit);
      log("debug", "auth.admin_users_listed", { count: users.length });
      return { users, nextCursor: rows.length > limit ? encodeCursor(users[users.length - 1]) : null };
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
      const updated = await db.transaction(async (tx) => {
        const group = await actorGroup(tx, actorId);
        const target = await targetUser(tx, targetId);
        if (target.group === "owner" && (group !== "owner" || actorId === targetId)) throw forbidden();
        if (changes.group === "owner" && group !== "owner") throw forbidden();
        if (target.group === "owner" && changes.group && changes.group !== "owner") {
          await protectLastOwner(tx, targetId);
        }
        if (changes.email !== undefined) await ensureEmailAvailable(tx, changes.email, targetId);
        const [edited] = await tx.update(user)
          .set({
            ...changes,
            ...(changes.email !== undefined && changes.email !== target.email ? { emailVerified: false } : {}),
            updatedAt: new Date(),
          })
          .where(eq(user.id, targetId)).returning(publicFields);
        return edited;
      }, { behavior: "immediate" });
      log("info", "auth.admin_user_updated", { changedFields: Object.keys(changes).join(",") });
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
