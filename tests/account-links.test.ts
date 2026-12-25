// Spec 005: the shared rules for emailed links, the database limits and the invitation status.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { consumeLink, findLink, issueLink, linkLifetime } from "../src/accounts/links";
import { takeSlot } from "../src/accounts/limits";
import { invitationStatus } from "../src/accounts/status";
import { openLocalDatabase, type WriteTransaction } from "../src/identity/database";
import { accountLink, user } from "../src/identity/schema";

async function fixture(t: TestContext) {
  const db = await openLocalDatabase("file::memory:");
  t.after(() => db.$client.close());
  await migrate(db, { migrationsFolder: "drizzle" });
  const now = new Date();
  await db.insert(user).values(["ana", "bia"].map((id) => ({
    id, name: id, email: `${id}@example.test`, createdAt: now, updatedAt: now,
  })));
  const write = <T>(work: (tx: WriteTransaction) => Promise<T>) => db.transaction(work, { behavior: "immediate" });
  return { db, write };
}

test("a link has a random 32-byte token, stored only as its SHA-256 hash, with the lifetime of its purpose", async (t) => {
  const { db, write } = await fixture(t);
  assert.deepEqual(linkLifetime, { invitation: 7 * 86_400_000, email_verification: 86_400_000, password_recovery: 3_600_000 });
  const now = Date.now();
  const link = await write((tx) => issueLink(tx, "password_recovery", { userId: "ana" }, {}, now));
  assert.match(link.token, /^[0-9a-f]{64}$/);
  assert.equal(link.expiresAt.getTime(), now + 3_600_000);
  const rows = await db.select().from(accountLink);
  assert.equal(rows[0].tokenHash, createHash("sha256").update(link.token).digest("hex"));
  assert.ok(!JSON.stringify(rows).includes(link.token));
  const other = await write((tx) => issueLink(tx, "password_recovery", { userId: "bia" }, {}, now));
  assert.notEqual(other.token, link.token);
});

test("a link works once, and unknown, expired, used, replaced and other-purpose tokens look the same", async (t) => {
  const { db, write } = await fixture(t);
  const now = Date.now();
  const first = await write((tx) => issueLink(tx, "password_recovery", { userId: "ana" }, {}, now));
  const verification = await write((tx) => issueLink(tx, "email_verification", { userId: "ana" }, {}, now));
  const second = await write((tx) => issueLink(tx, "password_recovery", { userId: "ana" }, {}, now));
  const find = (token: string, at = now) => findLink(db, "password_recovery", token, at);

  assert.equal(await find(first.token), undefined, "replaced");
  assert.equal(await find(verification.token), undefined, "another purpose");
  assert.equal(await find("0".repeat(64)), undefined, "unknown");
  assert.equal(await find("not a token"), undefined, "malformed");
  assert.equal(await find(second.token, now + 3_600_000), undefined, "expired");
  assert.equal((await find(second.token, now + 3_599_999))!.userId, "ana");
  assert.ok(await findLink(db, "email_verification", verification.token, now), "another purpose is kept");

  assert.equal((await write((tx) => consumeLink(tx, "password_recovery", second.token, now)))!.userId, "ana");
  assert.equal(await write((tx) => consumeLink(tx, "password_recovery", second.token, now)), undefined, "used");
});

test("a limit counts in a moving window and says when to try again", async (t) => {
  const { write } = await fixture(t);
  const now = Date.now();
  const take = (subject: string, at: number) => write((tx) => takeSlot(tx, "recovery_email", subject, at));
  for (let index = 0; index < 3; index++) assert.equal(await take("ana", now + index * 1000), undefined);
  assert.equal(await take("ana", now + 3000), 3597, "seconds until the oldest leaves the window");
  assert.equal(await take("bia", now + 3000), undefined, "each subject has its own count");
  assert.equal(await take("ana", now + 3_600_001), undefined);
});

test("an invitation is accepted, canceled, expired or pending", () => {
  const now = new Date();
  const later = new Date(now.getTime() + 1);
  const status = (values: Partial<Parameters<typeof invitationStatus>[0]>) =>
    invitationStatus({ acceptedAt: null, canceledAt: null, expiresAt: later, ...values }, now);
  assert.equal(status({}), "pending");
  assert.equal(status({ expiresAt: now }), "expired");
  assert.equal(status({ canceledAt: now, expiresAt: now }), "canceled");
  assert.equal(status({ acceptedAt: now, expiresAt: now }), "accepted");
});
