import { randomUUID } from "node:crypto";
import { log } from "../logging";
import type { Database } from "./database";
import { authEvents } from "./schema";

export async function recordAuthEvent(
  db: Database,
  event: Omit<typeof authEvents.$inferInsert, "id" | "occurredAt">,
) {
  await db.insert(authEvents).values({ id: randomUUID(), occurredAt: new Date(), ...event });
  log("debug", "auth.audit_persisted", { type: event.type, source: event.source, outcome: event.outcome });
}
