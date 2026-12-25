// The second factor rules of Spec 009. Every decision that consumes a code or counts an attempt happens in
// one immediate transaction, so simultaneous requests on any instance cannot both succeed or lose a count.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, count, eq, gt, lt } from "drizzle-orm";
import type { Database, WriteTransaction } from "../identity/database";
import { session } from "../identity/federation-schema";
import { authEvents, mfaChallenge, mfaFactor, mfaFailure, mfaLock, mfaRecoveryCode, mfaSetup } from "../identity/schema";
import { log } from "../logging";
import { createSecrets, newRecoveryCodes } from "./secrets";
import { matchingStep } from "./totp";

export const challengeLifetime = 10 * 60 * 1000;
const challengeAttempts = 5;
const accountAttempts = 10;
const attemptWindow = 15 * 60 * 1000;
const lockDuration = 15 * 60 * 1000;

/** A code from the authenticator app or a recovery code, never both. */
export type Proof = { code?: string; recoveryCode?: string };
export type Source = typeof authEvents.$inferSelect["source"];
export type Locked = { status: "locked"; retryAfterSeconds: number };
export type Verification =
  | { status: "ok"; factorId: string }
  | { status: "invalid_code" | "not_enabled" }
  | Locked;
export type PendingSignIn = { oauthQuery: string | null; returnTo: string | null };
export type ChallengeResult =
  | { status: "ok"; userId: string }
  | { status: "invalid_code" }
  | { status: "restart"; reason: "expired" | "attempts" }
  | Locked;

type MfaEvent = Extract<typeof authEvents.$inferSelect["type"], `mfa_${string}`>;
type Reader = Database | WriteTransaction;

export async function recordMfaEvent(
  db: Reader, type: MfaEvent,
  event: { accountId: string; source: Source; actorId?: string; details?: Record<string, string> },
) {
  await db.insert(authEvents).values({
    id: randomUUID(), occurredAt: new Date(), type, outcome: type === "mfa_failed" || type === "mfa_locked" ? "failure" : "success",
    ...event,
  });
}

const challengeId = (token: string) => createHash("sha256").update(token).digest("hex");

export function createFactors(db: Database, serverSecret: string) {
  const secrets = createSecrets(serverSecret);

  const enabled = (reader: Reader, userId: string) =>
    reader.select().from(mfaFactor).where(eq(mfaFactor.userId, userId)).get();

  async function lockOf(tx: Reader, userId: string, now: number): Promise<Locked | undefined> {
    const lock = await tx.select().from(mfaLock).where(eq(mfaLock.userId, userId)).get();
    const left = lock ? lock.lockedUntil.getTime() - now : 0;
    return left > 0 ? { status: "locked", retryAfterSeconds: Math.ceil(left / 1000) } : undefined;
  }

  async function recordFailure(tx: WriteTransaction, userId: string, source: Source, now: number) {
    await tx.delete(mfaFailure)
      .where(and(eq(mfaFailure.userId, userId), lt(mfaFailure.occurredAt, new Date(now - attemptWindow))));
    await tx.insert(mfaFailure).values({ id: randomUUID(), userId, occurredAt: new Date(now) });
    await recordMfaEvent(tx, "mfa_failed", { accountId: userId, source });
    const [{ failures }] = await tx.select({ failures: count() }).from(mfaFailure).where(eq(mfaFailure.userId, userId));
    if (failures < accountAttempts) return;
    const lockedUntil = new Date(now + lockDuration);
    await tx.insert(mfaLock).values({ userId, lockedUntil })
      .onConflictDoUpdate({ target: mfaLock.userId, set: { lockedUntil } });
    await tx.delete(mfaFailure).where(eq(mfaFailure.userId, userId));
    await recordMfaEvent(tx, "mfa_locked", { accountId: userId, source });
    log("warn", "auth.mfa_locked", { source });
  }

  /** Consumes the code or counts the attempt. The caller's transaction must commit either way. */
  async function verifyIn(tx: WriteTransaction, userId: string, proof: Proof, source: Source): Promise<Verification> {
    const now = Date.now();
    const factor = await enabled(tx, userId);
    if (!factor) return { status: "not_enabled" };
    const locked = await lockOf(tx, userId, now);
    if (locked) return locked;
    let accepted = false;
    if (proof.code !== undefined && proof.recoveryCode === undefined) {
      const step = await matchingStep(await secrets.open(userId, factor.secret), proof.code, now, factor.lastUsedStep);
      accepted = step !== undefined && (await tx.update(mfaFactor).set({ lastUsedStep: step })
        .where(and(eq(mfaFactor.userId, userId), lt(mfaFactor.lastUsedStep, step)))
        .returning({ userId: mfaFactor.userId })).length === 1;
    } else if (proof.recoveryCode !== undefined && proof.code === undefined) {
      const hash = await secrets.hashRecoveryCode(userId, proof.recoveryCode);
      accepted = (await tx.delete(mfaRecoveryCode)
        .where(and(eq(mfaRecoveryCode.userId, userId), eq(mfaRecoveryCode.hash, hash)))
        .returning({ id: mfaRecoveryCode.id })).length === 1;
      if (accepted) await recordMfaEvent(tx, "mfa_recovery_code_used", { accountId: userId, source });
    }
    if (accepted) return { status: "ok", factorId: factor.id };
    await recordFailure(tx, userId, source, now);
    log("warn", "auth.mfa_rejected", { source, method: proof.recoveryCode === undefined ? "totp" : "recovery_code" });
    return { status: "invalid_code" };
  }

  /** Cancels the previous set and returns the new one, which is never readable again. */
  async function replaceRecoveryCodes(tx: WriteTransaction, userId: string) {
    const codes = newRecoveryCodes();
    await tx.delete(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, userId));
    await tx.insert(mfaRecoveryCode).values(await Promise.all(codes.map(async (code) =>
      ({ id: randomUUID(), userId, hash: await secrets.hashRecoveryCode(userId, code) }))));
    return codes;
  }

  /** Makes a confirmed secret the account's second factor and returns its first recovery codes. */
  async function activate(tx: WriteTransaction, userId: string, secret: Uint8Array, lastUsedStep: number, source: Source) {
    const previous = await enabled(tx, userId);
    const row = { secret: await secrets.seal(userId, secret), lastUsedStep, createdAt: new Date() };
    await tx.insert(mfaFactor).values({ userId, id: previous?.id ?? randomUUID(), ...row })
      .onConflictDoUpdate({ target: mfaFactor.userId, set: row });
    await recordMfaEvent(tx, previous ? "mfa_replaced" : "mfa_enabled", { accountId: userId, source });
    return replaceRecoveryCodes(tx, userId);
  }

  /** Removes the factor and everything that depends on it, including pending attempts and blocks. */
  async function clear(tx: WriteTransaction, userId: string) {
    for (const table of [mfaFactor, mfaSetup, mfaRecoveryCode, mfaFailure, mfaLock, mfaChallenge]) {
      await tx.delete(table).where(eq(table.userId, userId));
    }
  }

  return {
    secrets,
    enabled,
    verifyIn,
    activate,
    replaceRecoveryCodes,
    clear,

    verify: (userId: string, proof: Proof, source: Source) =>
      db.transaction((tx) => verifyIn(tx, userId, proof, source), { behavior: "immediate" }),

    /**
     * Turns on a second factor without the browser steps, for tests on a disposable database.
     * No route or action may call it: it asks for no proof.
     */
    async enroll(userId: string) {
      const secret = new Uint8Array(randomBytes(20));
      const recoveryCodes = await db.transaction((tx) => activate(tx, userId, secret, 0, "sso"), { behavior: "immediate" });
      return { secret, recoveryCodes };
    },

    /**
     * Counts a wrong password given to change the second factor, so a stolen session cannot be used to guess
     * it. Returns the block, if any, whatever the password was: a blocked account learns nothing.
     */
    checkedPassword(userId: string, accepted: boolean, source: Source) {
      return db.transaction(async (tx) => {
        const now = Date.now();
        const locked = await lockOf(tx, userId, now);
        if (!locked && !accepted) await recordFailure(tx, userId, source, now);
        return locked;
      }, { behavior: "immediate" });
    },

    /** Remembers an accepted password until the second factor arrives. It is not a session. */
    async startChallenge(userId: string, pending: PendingSignIn) {
      const token = randomBytes(32).toString("hex");
      await db.transaction(async (tx) => {
        await tx.delete(mfaChallenge)
          .where(and(eq(mfaChallenge.userId, userId), lt(mfaChallenge.expiresAt, new Date())));
        await tx.insert(mfaChallenge)
          .values({ id: challengeId(token), userId, expiresAt: new Date(Date.now() + challengeLifetime), ...pending });
      }, { behavior: "immediate" });
      return token;
    },

    async readChallenge(token: string) {
      return db.select().from(mfaChallenge)
        .where(and(eq(mfaChallenge.id, challengeId(token)), gt(mfaChallenge.expiresAt, new Date()))).get();
    },

    completeChallenge(token: string, proof: Proof) {
      return db.transaction(async (tx): Promise<ChallengeResult> => {
        const id = challengeId(token);
        const pending = await tx.select().from(mfaChallenge)
          .where(and(eq(mfaChallenge.id, id), gt(mfaChallenge.expiresAt, new Date()))).get();
        const end = () => tx.delete(mfaChallenge).where(eq(mfaChallenge.id, id));
        if (!pending) return { status: "restart", reason: "expired" };
        const result = await verifyIn(tx, pending.userId, proof, "sso");
        if (result.status === "locked") return result;
        if (result.status === "ok") {
          await end();
          return { status: "ok", userId: pending.userId };
        }
        if (result.status === "not_enabled") {
          await end();
          return { status: "restart", reason: "expired" };
        }
        const failures = pending.failures + 1;
        if (failures >= challengeAttempts) {
          await end();
          return { status: "restart", reason: "attempts" };
        }
        await tx.update(mfaChallenge).set({ failures }).where(eq(mfaChallenge.id, id));
        return { status: "invalid_code" };
      }, { behavior: "immediate" });
    },

    /** Marks the browser session that completed the second factor. */
    async markSession(sessionId: string, reader: Reader = db) {
      await reader.update(session).set({ mfaVerifiedAt: new Date() }).where(eq(session.id, sessionId));
    },
  };
}

export type Factors = ReturnType<typeof createFactors>;
