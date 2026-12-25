// The limits of Spec 005, counted in the database because instances do not share memory. Call these in an
// immediate transaction, so simultaneous requests cannot lose a count.
import { randomUUID } from "node:crypto";
import { and, asc, eq, lte } from "drizzle-orm";
import type { WriteTransaction } from "../identity/database";
import { accountAttempt } from "../identity/schema";

type Kind = typeof accountAttempt.$inferSelect["kind"];
const minute = 60 * 1000;
const limits: Record<Kind, { most: number; window: number }> = {
  // For the whole installation.
  invitation_email: { most: 100, window: 60 * minute },
  recovery_email: { most: 3, window: 60 * minute },
  // Sent by the signed-in person, to an address that may not be theirs.
  verification_email: { most: 3, window: 60 * minute },
  wrong_password: { most: 10, window: 15 * minute },
};

/** The seconds to wait when the limit is reached. */
export async function limitReached(tx: WriteTransaction, kind: Kind, subject: string, now = Date.now()) {
  const { most, window } = limits[kind];
  const mine = and(eq(accountAttempt.kind, kind), eq(accountAttempt.subject, subject));
  await tx.delete(accountAttempt).where(and(mine, lte(accountAttempt.occurredAt, new Date(now - window))));
  const rows = await tx.select({ at: accountAttempt.occurredAt }).from(accountAttempt)
    .where(mine).orderBy(asc(accountAttempt.occurredAt)).limit(most);
  return rows.length < most ? undefined : Math.ceil((rows[0].at.getTime() + window - now) / 1000);
}

export async function countAttempt(tx: WriteTransaction, kind: Kind, subject: string, now = Date.now()) {
  await tx.insert(accountAttempt).values({ id: randomUUID(), kind, subject, occurredAt: new Date(now) });
}

/** Counts this one unless the limit is reached. */
export async function takeSlot(tx: WriteTransaction, kind: Kind, subject: string, now = Date.now()) {
  const wait = await limitReached(tx, kind, subject, now);
  if (wait === undefined) await countAttempt(tx, kind, subject, now);
  return wait;
}
