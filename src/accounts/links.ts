// The shared rules for emailed links (Spec 005). Only the hash of a token is stored. A live link is a row:
// using, replacing or canceling it deletes the row, so those and unknown or expired tokens are all the same
// "no link". Change what a link allows in the same immediate transaction that consumes it.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, inArray } from "drizzle-orm";
import type { Database, WriteTransaction } from "../identity/database";
import { accountLink } from "../identity/schema";

export type LinkPurpose = typeof accountLink.$inferSelect["purpose"];
export type LinkSubject = { userId: string } | { invitationId: string };

const hour = 60 * 60 * 1000;
export const linkLifetime: Record<LinkPurpose, number> = {
  invitation: 7 * 24 * hour, email_verification: 24 * hour, password_recovery: hour,
};

/** The pages that receive the links. */
export const linkPage: Record<LinkPurpose, string> = {
  invitation: "/invite", email_verification: "/verify-email", password_recovery: "/reset-password",
};
export const linkPath = (purpose: LinkPurpose, token: string) => `${linkPage[purpose]}?token=${token}`;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const of = (subject: LinkSubject) => "userId" in subject
  ? eq(accountLink.userId, subject.userId) : eq(accountLink.invitationId, subject.invitationId);
const live = (purpose: LinkPurpose, token: string, now: number) => and(
  eq(accountLink.tokenHash, hashToken(token)), eq(accountLink.purpose, purpose),
  gt(accountLink.expiresAt, new Date(now)));

export async function dropLinks(tx: WriteTransaction, subject: LinkSubject, purposes?: LinkPurpose[]) {
  await tx.delete(accountLink).where(and(of(subject), purposes ? inArray(accountLink.purpose, purposes) : undefined));
}

/** Cancels the previous link for the same purpose and returns the only copy of the new token. */
export async function issueLink(
  tx: WriteTransaction, purpose: LinkPurpose, subject: LinkSubject,
  about: { id?: string; email?: string; returnTo?: string } = {}, now = Date.now(),
) {
  const { id = randomUUID(), ...rest } = about;
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(now + linkLifetime[purpose]);
  await dropLinks(tx, subject, [purpose]);
  await tx.insert(accountLink).values({ id, purpose, tokenHash: hashToken(token), expiresAt, ...subject, ...rest });
  return { id, token, expiresAt };
}

/** For showing a page. It changes nothing, because mail scanners open links. */
export async function findLink(reader: Database | WriteTransaction, purpose: LinkPurpose, token: string, now = Date.now()) {
  return reader.select().from(accountLink).where(live(purpose, token, now)).get();
}

export async function consumeLink(tx: WriteTransaction, purpose: LinkPurpose, token: string, now = Date.now()) {
  const [used] = await tx.delete(accountLink).where(live(purpose, token, now)).returning();
  return used;
}
