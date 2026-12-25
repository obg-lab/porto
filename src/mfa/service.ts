// What the setup, account, and sign-in screens call. Expected outcomes are results, not exceptions.
import { randomBytes } from "node:crypto";
import { and, count, eq, gt } from "drizzle-orm";
import type { createBrowserSession } from "../identity/browser-session";
import type { Database } from "../identity/database";
import type { createFederation } from "../identity/federation";
import type { Group } from "../identity/groups";
import { verifyPassword } from "../identity/password";
import { account, mfaRecoveryCode, mfaSetup } from "../identity/schema";
import { log, withSensitiveValues } from "../logging";
import { type Factors, type Locked, type Proof, recordMfaEvent } from "./factors";
import { base32Encode, matchingStep, otpauthUri } from "./totp";

const setupLifetime = 15 * 60 * 1000;

type SessionProblem = { status: "signed_out" | "expired" };
export type MfaStatus = { status: "ok"; enabled: boolean; group: Group; recoveryCodesLeft: number } | SessionProblem;
export type SetupSecret = { status: "ok"; secret: string; uri: string };
export type BeginSetup = SetupSecret | SessionProblem | { status: "already_enabled" };
export type ConfirmSetup =
  | { status: "ok"; recoveryCodes: string[] }
  | SessionProblem
  // `no_setup`: it expired or was replaced; begin again.
  | { status: "invalid_code" | "no_setup" };
type ProofProblem = SessionProblem | { status: "not_enabled" | "invalid_password" | "invalid_code" } | Locked;
export type BeginReplace = SetupSecret | ProofProblem;
export type NewRecoveryCodes = { status: "ok"; recoveryCodes: string[] } | ProofProblem;
export type RemoveSecondFactor = { status: "ok" } | ProofProblem | { status: "required_for_role" };
export type PasswordProof = Proof & { password: string };

type Dependencies = {
  factors: Factors;
  browser: ReturnType<typeof createBrowserSession>;
  federation: Pick<ReturnType<typeof createFederation>, "pendingSignIn" | "verifySecondFactor">;
  /** The name authenticator apps show beside the account. */
  issuer: string;
};

export function createMfa(db: Database, { factors, browser, federation, issuer }: Dependencies) {
  // Setup and changes need a sign-in as recent as the panel does.
  async function session(headers: Headers) {
    const found = await browser.current(headers);
    if (!found) return { problem: { status: "signed_out" } as const };
    if (browser.expired(found.signedInAt)) return { problem: { status: "expired" } as const };
    return { found };
  }
  type Signed = NonNullable<Awaited<ReturnType<typeof browser.current>>>;

  const setupOf = (userId: string, sessionId: string) => and(
    eq(mfaSetup.userId, userId), eq(mfaSetup.sessionId, sessionId), gt(mfaSetup.expiresAt, new Date()));
  const shown = (secret: Uint8Array, email: string): SetupSecret => {
    const text = base32Encode(secret);
    return { status: "ok", secret: text, uri: otpauthUri(text, email, issuer) };
  };

  async function newSetup(found: Signed, replaces: boolean) {
    const secret = new Uint8Array(randomBytes(20));
    const row = {
      sessionId: found.sessionId, secret: await factors.secrets.seal(found.userId, secret), replaces,
      expiresAt: new Date(Date.now() + setupLifetime),
    };
    await db.insert(mfaSetup).values({ userId: found.userId, ...row })
      .onConflictDoUpdate({ target: mfaSetup.userId, set: row });
    return shown(secret, found.email);
  }

  // Password and a current code or recovery code, then the change, in the session that asked.
  async function proven<T extends { status: "ok" }>(
    headers: Headers, { password, ...proof }: PasswordProof, change: (found: Signed) => Promise<T>,
  ): Promise<T | ProofProblem> {
    const { found, problem } = await session(headers);
    if (problem) return problem;
    if (!found.factorId) return { status: "not_enabled" };
    return withSensitiveValues([password, proof.code, proof.recoveryCode], async () => {
      const credential = await db.select({ hash: account.password }).from(account)
        .where(and(eq(account.userId, found.userId), eq(account.providerId, "credential"))).get();
      const accepted = Boolean(credential?.hash) && await verifyPassword({ hash: credential!.hash!, password });
      const locked = await factors.checkedPassword(found.userId, accepted, "sso");
      if (locked) return locked;
      if (!accepted) {
        log("warn", "auth.mfa_change_rejected", { reason: "invalid_password" });
        return { status: "invalid_password" } as const;
      }
      const verified = await factors.verify(found.userId, proof, "sso");
      if (verified.status !== "ok") return verified;
      await factors.markSession(found.sessionId);
      return change(found);
    });
  }

  return {
    pendingSignIn: federation.pendingSignIn,
    verifySignIn: federation.verifySecondFactor,

    async status(headers: Headers): Promise<MfaStatus> {
      const { found, problem } = await session(headers);
      if (problem) return problem;
      const [{ left }] = await db.select({ left: count() }).from(mfaRecoveryCode)
        .where(eq(mfaRecoveryCode.userId, found.userId));
      return { status: "ok", enabled: Boolean(found.factorId), group: found.group, recoveryCodesLeft: left };
    },

    /** Returns the same secret while it is pending, so reloading the page keeps the scanned one. */
    async beginSetup(headers: Headers): Promise<BeginSetup> {
      const { found, problem } = await session(headers);
      if (problem) return problem;
      if (found.factorId) return { status: "already_enabled" };
      const pending = await db.select().from(mfaSetup).where(setupOf(found.userId, found.sessionId)).get();
      return pending && !pending.replaces
        ? shown(await factors.secrets.open(found.userId, pending.secret), found.email)
        : newSetup(found, false);
    },

    /** Finishes a first setup or a replacement. The recovery codes are returned only here. */
    async confirmSetup(headers: Headers, { code }: { code: string }): Promise<ConfirmSetup> {
      const { found, problem } = await session(headers);
      if (problem) return problem;
      return withSensitiveValues([code], () => db.transaction(async (tx): Promise<ConfirmSetup> => {
        const mine = setupOf(found.userId, found.sessionId);
        const pending = await tx.select().from(mfaSetup).where(mine).get();
        // A first setup must not replace a factor that was turned on meanwhile.
        if (!pending || (!pending.replaces && await factors.enabled(tx, found.userId))) return { status: "no_setup" };
        const secret = await factors.secrets.open(found.userId, pending.secret);
        const step = await matchingStep(secret, code, Date.now(), 0);
        if (step === undefined) return { status: "invalid_code" };
        await tx.delete(mfaSetup).where(mine);
        const recoveryCodes = await factors.activate(tx, found.userId, secret, step, "sso");
        await factors.markSession(found.sessionId, tx);
        return { status: "ok", recoveryCodes };
      }, { behavior: "immediate" }));
    },

    /** Proves the current factor, then returns a new secret for `confirmSetup`. The old one works until then. */
    async beginReplace(headers: Headers, proof: PasswordProof): Promise<BeginReplace> {
      return proven(headers, proof, (found) => newSetup(found, true));
    },

    async createRecoveryCodes(headers: Headers, proof: PasswordProof): Promise<NewRecoveryCodes> {
      return proven(headers, proof, (found) => db.transaction(async (tx) => {
        const recoveryCodes = await factors.replaceRecoveryCodes(tx, found.userId);
        await recordMfaEvent(tx, "mfa_recovery_codes_created", { accountId: found.userId, source: "sso" });
        return { status: "ok" as const, recoveryCodes };
      }, { behavior: "immediate" }));
    },

    /** Members only: an administrator can replace the second factor but not remove it. */
    async remove(headers: Headers, proof: PasswordProof): Promise<RemoveSecondFactor> {
      const { found, problem } = await session(headers);
      if (problem) return problem;
      if (found.group !== "member") return { status: "required_for_role" };
      return proven(headers, proof, () => db.transaction(async (tx) => {
        await factors.clear(tx, found.userId);
        await recordMfaEvent(tx, "mfa_disabled", { accountId: found.userId, source: "sso" });
        return { status: "ok" as const };
      }, { behavior: "immediate" }));
    },
  };
}
