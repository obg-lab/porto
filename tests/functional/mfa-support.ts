// Second factor helpers for the functional and browser tests. Unlike support.ts, these use Porto's domain
// functions on the disposable database: there is no HTTP operation that sets up a second factor, and the
// sign-in screens do not exist yet. Nothing here prints secrets or codes.
import { mkdir, rmdir } from "node:fs/promises";
import { eq, or } from "drizzle-orm";
import { type Database, openLocalDatabase } from "../../src/identity/database";
import { createFederation } from "../../src/identity/federation";
import { mfaFactor, user } from "../../src/identity/schema";
import { createFactors } from "../../src/mfa/factors";
import { base32Encode, hotp } from "../../src/mfa/totp";

function setting(name: `PORTO_TEST_${string}`) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run these tests with pnpm test:functional or test:e2e.`);
  return value;
}
const secret = () => setting("PORTO_TEST_AUTH_SECRET");

// The server writes to the same file, and SQLite refuses a second writer at once. Try again on a new connection.
export async function withDatabase<T>(work: (db: Database) => Promise<T>) {
  for (let attempt = 1; ; attempt++) {
    const db = await openLocalDatabase(setting("PORTO_TEST_DATABASE_URL"));
    try {
      return await work(db);
    } catch (error) {
      if (attempt >= 50 || !JSON.stringify(error, Object.getOwnPropertyNames(error)).includes("SQLITE_BUSY")
        && !String((error as { cause?: unknown }).cause).includes("SQLITE_BUSY")) throw error;
      await new Promise((done) => setTimeout(done, 20 + Math.random() * 80));
    } finally {
      (db as unknown as { $client: { close(): void } }).$client.close();
    }
  }
}

const find = (db: Database, account: string) => db.select({ id: user.id, group: user.group }).from(user)
  .where(or(eq(user.id, account), eq(user.email, account.toLowerCase()))).get();

/** Turns on the second factor of an account, by ID or email. */
export function enableMfa(account: string) {
  return withDatabase(async (db) => {
    const { id } = (await find(db, account))!;
    const { secret: key, recoveryCodes } = await createFactors(db, secret()).enroll(id);
    return { secret: base32Encode(key), recoveryCodes };
  });
}

// Test files run in parallel and share the owner, so one code at a time is taken and used.
async function locked<T>(userId: string, work: () => Promise<T>) {
  const path = `${setting("PORTO_TEST_DATABASE_URL").replace(/^file:/, "")}.mfa-${userId}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      await mkdir(path);
      break;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
  try {
    return await work();
  } finally {
    await rmdir(path);
  }
}

/**
 * Gives `run` a code that the account has not used, when it has a second factor. An administrator without
 * one gets it turned on first; a member without one gets no code.
 */
export async function withCode<T>(account: string, run: (code: string | undefined) => Promise<T>): Promise<T> {
  const found = await withDatabase((db) => find(db, account));
  if (!found) return run(undefined);
  return locked(found.id, async () => {
    const code = await withDatabase(async (db) => {
      const factors = createFactors(db, secret());
      let factor = await factors.enabled(db, found.id);
      if (!factor) {
        if (found.group === "member") return undefined;
        await factors.enroll(found.id);
        factor = (await factors.enabled(db, found.id))!;
      }
      const now = Math.floor(Date.now() / 30_000);
      // Not the previous step: it expires if the clock moves on before the request arrives.
      let step = Math.max(factor.lastUsedStep + 1, now);
      // A test can sign in more often than the window has codes: forget the used ones.
      if (step > now + 1) {
        await db.update(mfaFactor).set({ lastUsedStep: 0 }).where(eq(mfaFactor.userId, found.id));
        step = now;
      }
      return hotp(await factors.secrets.open(found.id, factor.secret), step);
    });
    return run(code);
  });
}

/** The second step of a browser sign-in, for the cookies the first step set. Returns what the screen would. */
export function completeSecondFactor(email: string, cookie: string) {
  return withCode(email, (code) => withDatabase((db) => {
    const origin = setting("PORTO_TEST_ORIGIN");
    const federation = createFederation(db, {
      baseURL: origin, secret: secret(), ttl: 900, logoutUrls: [],
      mcp: { resource: setting("PORTO_TEST_MCP_RESOURCE_URL") },
    });
    return federation.verifySecondFactor(
      new Request(`${origin}/sso/second-factor`, { method: "POST", headers: { cookie, origin } }), { code });
  }));
}
