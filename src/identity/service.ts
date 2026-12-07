import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, ne } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import type { Database, WriteTransaction } from "./database";
import type { Group } from "./groups";
import { account, user } from "./schema";

export type AuthConfig = { baseURL: string; secret: string; ttl: number };
type Credentials = { name: string; email: string; password: string };
type DbReader = Database | WriteTransaction;
const audience = "porto-admin";
const publicFields = { id: user.id, name: user.name, email: user.email, group: user.group };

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

async function actorGroup(db: DbReader, id: string) {
  const actor = await db.select({ group: user.group }).from(user).where(eq(user.id, id)).get();
  if (!actor) throw unauthorized();
  if (actor.group === "member") throw forbidden();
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

export function createIdentity(db: Database, config: AuthConfig) {
  const auth = betterAuth({
    baseURL: config.baseURL,
    secret: config.secret,
    database: drizzleAdapter(db, { provider: "sqlite", schema: { user, account } }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
  });
  const key = new TextEncoder().encode(config.secret);

  return {
    async seed(loadCredentials: () => Credentials) {
      if (await hasOwner(db)) return false;
      const { password, ...profile } = loadCredentials();
      const context = await auth.$context;
      const hash = await context.password.hash(password);
      return db.transaction(async (tx) => {
        if (await hasOwner(tx)) return false;
        await insertUser(tx, profile, "owner", hash);
        return true;
      });
    },

    // Use Better Auth's credential store and password verifier, not its session endpoints.
    async login(email: string, password: string) {
      const context = await auth.$context;
      const record = await context.internalAdapter.findUserByEmail(email, { includeAccounts: true });
      const hash = record?.accounts.find((entry) => entry.providerId === "credential")?.password;
      if (!record || !hash) {
        await context.password.hash(password);
        throw invalidCredentials();
      }
      if (!(await context.password.verify({ hash, password }))) throw invalidCredentials();
      await actorGroup(db, record.user.id);

      const accessToken = await new SignJWT({})
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(record.user.id)
        .setIssuer(config.baseURL)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + config.ttl)
        .sign(key);
      return { accessToken, tokenType: "Bearer", expiresIn: config.ttl };
    },

    async authenticate(authorization: string | null) {
      const token = authorization?.match(/^Bearer (\S+)$/i)?.[1];
      if (!token) throw unauthorized();
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ["HS256"], typ: "JWT", issuer: config.baseURL, audience,
          requiredClaims: ["sub", "iat", "exp"],
        });
        if (payload.sub) return payload.sub;
      } catch {
        throw unauthorized();
      }
      throw unauthorized();
    },

    async list(actorId: string) {
      const group = await actorGroup(db, actorId);
      return db.select(publicFields).from(user)
        .where(group === "owner" ? undefined : ne(user.group, "owner"))
        .orderBy(user.email);
    },

    async get(actorId: string, targetId: string) {
      const group = await actorGroup(db, actorId);
      const target = await targetUser(db, targetId);
      if (group !== "owner" && target.group === "owner") throw notFound();
      return target;
    },

    async create(actorId: string, { password, group, ...profile }: Credentials & { group: Group }) {
      const actor = await actorGroup(db, actorId);
      if (group === "owner" && actor !== "owner") throw forbidden();
      const hash = await (await auth.$context).password.hash(password);
      return db.transaction(async (tx) => {
        const currentActor = await actorGroup(tx, actorId);
        if (group === "owner" && currentActor !== "owner") throw forbidden();
        await ensureEmailAvailable(tx, profile.email);
        return insertUser(tx, profile, group, hash);
      });
    },

    async edit(actorId: string, targetId: string, changes: { name?: string; email?: string; group?: Group }) {
      return db.transaction(async (tx) => {
        const group = await actorGroup(tx, actorId);
        const target = await targetUser(tx, targetId);
        if (target.group === "owner" && (group !== "owner" || actorId === targetId)) throw forbidden();
        if (changes.group === "owner" && group !== "owner") throw forbidden();
        if (target.group === "owner" && changes.group && changes.group !== "owner") {
          await protectLastOwner(tx, targetId);
        }
        if (changes.email !== undefined) await ensureEmailAvailable(tx, changes.email, targetId);
        const [updated] = await tx.update(user)
          .set({
            ...changes,
            ...(changes.email !== undefined && changes.email !== target.email ? { emailVerified: false } : {}),
            updatedAt: new Date(),
          })
          .where(eq(user.id, targetId)).returning(publicFields);
        return updated;
      });
    },

    async remove(actorId: string, targetId: string) {
      return db.transaction(async (tx) => {
        const group = await actorGroup(tx, actorId);
        if (actorId === targetId) {
          throw new IdentityError(403, "self_delete", "You cannot delete your own account.");
        }
        const target = await targetUser(tx, targetId);
        if (target.group === "owner") {
          if (group !== "owner") throw forbidden();
          await protectLastOwner(tx, targetId);
        }
        await tx.delete(user).where(eq(user.id, targetId));
      });
    },
  };
}
