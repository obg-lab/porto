// Spec 005: email verification, password recovery and password change. Expected outcomes of the screens'
// functions are results, not exceptions; the administrative ones throw IdentityError, as the REST API does.
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { and, eq } from "drizzle-orm";
import type { EmailOptions } from "../email";
import type { createBrowserSession } from "../identity/browser-session";
import type { Database, WriteTransaction } from "../identity/database";
import { session as sessions } from "../identity/federation-schema";
import { hashPassword, verifyPassword } from "../identity/password";
import { returnPath } from "../identity/return-path";
import { account, mfaChallenge, mfaSetup, user } from "../identity/schema";
import { actorGroup, IdentityError } from "../identity/service";
import { errorDetails, log, withSensitiveValues } from "../logging";
import { recordAccountEvent } from "./events";
import { emailInput, newPasswordInput } from "./input";
import { consumeLink, dropLinks, findLink, issueLink, type LinkPurpose } from "./links";
import { countAttempt, limitReached, takeSlot } from "./limits";
import { sendLink, sendNotice } from "./mail";

type SessionEnd = (
  tx: WriteTransaction, userId: string,
  options: { keep?: string; kind: "password"; reason: "password_reset" | "password_changed" },
) => Promise<() => Promise<void>>;

type Dependencies = {
  /** Porto's authentication secret, which signs an application's authorization request. */
  secret: string;
  browser: ReturnType<typeof createBrowserSession>;
  endSessions: SessionEnd;
  email?: EmailOptions;
  /**
   * Every recovery request takes `minimumMs`, whatever happens. The send is given up after `sendTimeoutMs`,
   * well before that, so a slow provider cannot make the request for an existing account take longer.
   */
  recovery?: { minimumMs?: number; sendTimeoutMs?: number };
};

export type Delivery = "sent" | "failed";
export type Profile =
  | { status: "ok"; name: string; email: string; emailVerified: boolean }
  | { status: "signed_out" };
export type SendOwnVerification =
  | { status: Delivery | "already_verified" | "signed_out" }
  | { status: "limited"; retryAfterSeconds: number };
export type OpenLink = { status: "ok"; email: string } | { status: "invalid" };
export type ConfirmEmail = { status: "ok" } | { status: "invalid" };
export type RecoveryRequest = {
  email: string;
  /** The signed query of an application's sign-in, as the sign-in page received it. */
  oauthQuery?: string;
  /** The destination of a direct sign-in (see `returnPath`). */
  returnTo?: string;
};
export type RequestRecovery = { status: "ok" } | { status: "invalid_input" };
export type ResetPassword =
  | { status: "ok"; redirectTo: string | null }
  | { status: "invalid" }
  | { status: "invalid_input"; fields: "password"[] };
export type ChangePassword =
  | { status: "ok" | "signed_out" | "expired" | "invalid_password" }
  | { status: "invalid_input"; fields: "newPassword"[] }
  | { status: "locked"; retryAfterSeconds: number };

// Added by the OAuth provider when it signs a request for the sign-in page.
const signatureParameters = ["sig", "exp", "ba_iat", "ba_pl", "ba_param"];
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function createAccounts(db: Database, { secret, browser, endSessions, email, recovery = {} }: Dependencies) {
  const { minimumMs = 4000, sendTimeoutMs = 3000 } = recovery;

  const credentialOf = (userId: string) => and(eq(account.userId, userId), eq(account.providerId, "credential"));

  async function target(actorId: string, targetId: string) {
    const group = await actorGroup(db, actorId);
    const found = await db.select().from(user).where(eq(user.id, targetId)).get();
    if (!found || (group !== "owner" && found.group === "owner")) {
      throw new IdentityError(404, "user_not_found", "User not found.");
    }
    return found;
  }

  const verificationLink = (tx: WriteTransaction, to: { id: string; email: string }) =>
    issueLink(tx, "email_verification", { userId: to.id }, { email: to.email });
  const deliver = (purpose: LinkPurpose, to: string, link: { id: string; token: string }, options = email) =>
    withSensitiveValues([link.token], () => sendLink(purpose, to, link, options));

  // A link about an account, while the account still has the address it was sent to.
  async function accountLinkOf(reader: Database | WriteTransaction, purpose: LinkPurpose, token: string) {
    const link = await findLink(reader, purpose, token);
    if (!link?.userId) return undefined;
    const owner = await reader.select().from(user).where(eq(user.id, link.userId)).get();
    if (!owner || owner.email !== link.email || (purpose === "password_recovery" && !owner.emailVerified)) return undefined;
    return { link, user: owner };
  }

  // Where to go after the reset. The browser only carries the request; Porto checks its own signature.
  async function destination({ oauthQuery, returnTo }: RecoveryRequest) {
    if (oauthQuery) {
      if (oauthQuery.length > 4096 || !(await verifyOAuthQueryParams(oauthQuery, secret))) return undefined;
      const query = new URLSearchParams(oauthQuery);
      for (const name of signatureParameters) query.delete(name);
      return `/oauth/authorize?${query}`;
    }
    const path = returnPath(returnTo);
    return path ? `/sso/sign-in?return_to=${encodeURIComponent(path)}` : undefined;
  }

  async function recover(address: string, request: RecoveryRequest) {
    const returnTo = await destination(request);
    const found = await db.select().from(user).where(eq(user.email, address)).get();
    const issued = await db.transaction(async (tx) => {
      // The account can change between the read and the lock.
      const current = found && await tx.select().from(user).where(and(eq(user.id, found.id), eq(user.email, address))).get();
      const link = current?.emailVerified && await takeSlot(tx, "recovery_email", current.id) === undefined
        ? await issueLink(tx, "password_recovery", { userId: current.id }, { email: address, returnTo })
        : undefined;
      // An unknown address is not recorded.
      await recordAccountEvent(tx, "password_reset_requested",
        { accountId: current?.id, outcome: link ? "success" : "failure" });
      return link;
    }, { behavior: "immediate" });
    if (issued) await deliver("password_recovery", address, issued, { ...email, timeoutMs: sendTimeoutMs });
  }

  // Every way of changing a password: the new hash, the time that older tokens are compared with, and
  // whatever was started with the old one.
  async function setPassword(tx: WriteTransaction, userId: string, hash: string) {
    const now = new Date();
    await tx.update(account).set({ password: hash, updatedAt: now }).where(credentialOf(userId));
    await tx.update(user).set({ passwordChangedAt: now, updatedAt: now }).where(eq(user.id, userId));
    await dropLinks(tx, { userId }, ["password_recovery"]);
    await tx.delete(mfaChallenge).where(eq(mfaChallenge.userId, userId));
    await tx.delete(mfaSetup).where(eq(mfaSetup.userId, userId));
  }

  async function signedIn(headers: Headers) {
    const current = await browser.current(headers);
    if (!current) return undefined;
    return { ...current, user: (await db.select().from(user).where(eq(user.id, current.userId)).get())! };
  }

  return {
    async emailStatus(actorId: string, userId: string) {
      return { emailVerified: (await target(actorId, userId)).emailVerified };
    },

    async sendVerification(actorId: string, userId: string) {
      const to = await target(actorId, userId);
      if (to.emailVerified) throw new IdentityError(409, "email_already_verified", "The email is already verified.");
      const link = await db.transaction((tx) => verificationLink(tx, to), { behavior: "immediate" });
      return { delivery: await deliver("email_verification", to.email, link), expiresAt: link.expiresAt.toISOString() };
    },

    /** Name, email and verification of the signed-in person, for "Minha conta". */
    async profile(headers: Headers): Promise<Profile> {
      const current = await signedIn(headers);
      if (!current) return { status: "signed_out" };
      const { name, email: address, emailVerified } = current.user;
      return { status: "ok", name, email: address, emailVerified };
    },

    async sendOwnVerification(headers: Headers): Promise<SendOwnVerification> {
      const current = await signedIn(headers);
      if (!current) return { status: "signed_out" };
      if (current.user.emailVerified) return { status: "already_verified" };
      const issued = await db.transaction(async (tx) => {
        const retryAfterSeconds = await takeSlot(tx, "verification_email", current.userId);
        return retryAfterSeconds === undefined ? { link: await verificationLink(tx, current.user) } : { retryAfterSeconds };
      }, { behavior: "immediate" });
      if (!issued.link) return { status: "limited", retryAfterSeconds: issued.retryAfterSeconds };
      return { status: await deliver("email_verification", current.user.email, issued.link) };
    },

    /** For the page the link opens. It changes nothing. */
    async openVerification(token: string): Promise<OpenLink> {
      const found = await accountLinkOf(db, "email_verification", token);
      return found ? { status: "ok", email: found.user.email } : { status: "invalid" };
    },

    async confirmEmail(token: string): Promise<ConfirmEmail> {
      return withSensitiveValues([token], () => db.transaction(async (tx): Promise<ConfirmEmail> => {
        const found = await accountLinkOf(tx, "email_verification", token);
        if (!found || !(await consumeLink(tx, "email_verification", token))) return { status: "invalid" };
        await tx.update(user).set({ emailVerified: true, updatedAt: new Date() }).where(eq(user.id, found.user.id));
        await recordAccountEvent(tx, "email_verified", { accountId: found.user.id });
        return { status: "ok" };
      }, { behavior: "immediate" }));
    },

    /**
     * The same answer after the same time for known, unknown, unverified and limited addresses. It does not
     * wait for the work: running after the response is not proven on Azion, and the time must not depend on it.
     */
    async requestPasswordRecovery(request: RecoveryRequest): Promise<RequestRecovery> {
      const address = emailInput.safeParse(request.email);
      if (!address.success) return { status: "invalid_input" };
      const answer = pause(minimumMs);
      // A failure must not change the answer either.
      void recover(address.data, request)
        .catch((error) => log("error", "accounts.recovery_failed", { error: errorDetails(error) }));
      await answer;
      return { status: "ok" };
    },

    /** For the page the link opens. It changes nothing. */
    async openPasswordReset(token: string): Promise<OpenLink> {
      const found = await accountLinkOf(db, "password_recovery", token);
      return found ? { status: "ok", email: found.user.email } : { status: "invalid" };
    },

    /** Does not sign the person in. */
    async resetPassword(token: string, newPassword: string): Promise<ResetPassword> {
      return withSensitiveValues([token, newPassword], async (): Promise<ResetPassword> => {
        if (!(await accountLinkOf(db, "password_recovery", token))) return { status: "invalid" };
        if (!newPasswordInput.safeParse(newPassword).success) return { status: "invalid_input", fields: ["password"] };
        const hash = await hashPassword(newPassword);
        const done = await db.transaction(async (tx) => {
          const found = await accountLinkOf(tx, "password_recovery", token);
          if (!found || !(await consumeLink(tx, "password_recovery", token))) return undefined;
          const { id, email: address } = found.user;
          await setPassword(tx, id, hash);
          const afterCommit = await endSessions(tx, id, { kind: "password", reason: "password_reset" });
          await recordAccountEvent(tx, "password_reset", { accountId: id });
          return { address, redirectTo: found.link.returnTo, afterCommit };
        }, { behavior: "immediate" });
        if (!done) return { status: "invalid" };
        await done.afterCommit();
        await sendNotice("password_changed", done.address, email);
        return { status: "ok", redirectTo: done.redirectTo };
      });
    },

    /** Keeps this browser session and ends the others. */
    async changePassword(
      headers: Headers, { currentPassword, newPassword }: { currentPassword: string; newPassword: string },
    ): Promise<ChangePassword> {
      const current = await signedIn(headers);
      if (!current) return { status: "signed_out" };
      if (browser.expired(current.signedInAt)) return { status: "expired" };
      if (!newPasswordInput.safeParse(newPassword).success) return { status: "invalid_input", fields: ["newPassword"] };
      return withSensitiveValues([currentPassword, newPassword], async (): Promise<ChangePassword> => {
        const credential = await db.select({ hash: account.password }).from(account)
          .where(credentialOf(current.userId)).get();
        const accepted = currentPassword.length <= 128 && Boolean(credential?.hash)
          && await verifyPassword({ hash: credential!.hash!, password: currentPassword });
        // A blocked account learns nothing, whatever the password was.
        const retryAfterSeconds = await db.transaction(async (tx) => {
          const wait = await limitReached(tx, "wrong_password", current.userId);
          if (wait === undefined && !accepted) await countAttempt(tx, "wrong_password", current.userId);
          return wait;
        }, { behavior: "immediate" });
        if (retryAfterSeconds !== undefined) return { status: "locked", retryAfterSeconds };
        if (!accepted) {
          log("warn", "accounts.password_change_rejected", { reason: "invalid_password" });
          return { status: "invalid_password" };
        }
        const hash = await hashPassword(newPassword);
        const done = await db.transaction(async (tx) => {
          // A reset or another change may have happened while hashing.
          if (!(await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, current.sessionId)).get())) {
            return { status: "signed_out" as const };
          }
          const now = await tx.select({ hash: account.password }).from(account).where(credentialOf(current.userId)).get();
          if (now?.hash !== credential!.hash) return { status: "invalid_password" as const };
          await setPassword(tx, current.userId, hash);
          const afterCommit = await endSessions(tx, current.userId,
            { keep: current.sessionId, kind: "password", reason: "password_changed" });
          await recordAccountEvent(tx, "password_changed", { accountId: current.userId });
          return { status: "ok" as const, afterCommit };
        }, { behavior: "immediate" });
        if (done.status !== "ok") return { status: done.status };
        await done.afterCommit();
        await sendNotice("password_changed", current.user.email, email);
        return { status: "ok" };
      });
    },
  };
}
