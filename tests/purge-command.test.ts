// `pnpm db:purge-history` as an operator runs it, against a disposable database.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { migrate } from "drizzle-orm/libsql/migrator";
import { openLocalDatabase } from "../src/identity/database";
import { authEvents, invitation } from "../src/identity/schema";

test("the purge command applies one period to history and closed invitations", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "porto-purge-"));
  const url = `file:${join(dir, "test.db")}`;
  const db = await openLocalDatabase(url);
  t.after(async () => {
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  for (const days of [50, 10]) {
    await db.insert(authEvents).values({
      id: `${days}`, occurredAt: ago(days), type: "porto_sign_in", source: "sso", outcome: "success",
    });
    await db.insert(invitation).values({
      id: `${days}`, email: `person-${days}@example.test`, group: "member", inviterId: "owner", deliveryId: `${days}`,
      delivery: "sent", createdAt: ago(60), expiresAt: ago(53), canceledAt: ago(days),
    });
  }
  // Set here, so the repository's own .env cannot point the command at another database.
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/database.ts", "purge-history"], {
    env: { ...process.env, PORTO_DATABASE_URL: url, PORTO_DATABASE_AUTH_TOKEN: "", PORTO_HISTORY_RETENTION_DAYS: "30" },
  });
  assert.equal(stdout, "Deleted 1 history events and 1 closed invitations older than 30 days.\n");
  assert.deepEqual((await db.select({ id: authEvents.id }).from(authEvents)), [{ id: "10" }]);
  assert.deepEqual((await db.select({ id: invitation.id }).from(invitation)), [{ id: "10" }]);
});
