import { randomUUID } from "node:crypto";
import type { WriteTransaction } from "../identity/database";
import { authEvents } from "../identity/schema";

type Event = typeof authEvents.$inferInsert;
export type AccountEvent = Extract<Event["type"],
  `invitation_${string}` | `email_${string}` | `password_${string}`>;

/** In the transaction of the change it describes. Never an address, a link or a token. */
export async function recordAccountEvent(
  tx: WriteTransaction, type: AccountEvent,
  event: Partial<Pick<Event, "accountId" | "actorId" | "source" | "outcome" | "details">> = {},
) {
  const id = randomUUID();
  await tx.insert(authEvents).values({ id, occurredAt: new Date(), type, source: "sso", outcome: "success", ...event });
  return id;
}
