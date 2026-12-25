// Better Auth limits sign-in paths only in production, which it decides when first imported: its own file.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the ingress-style limit on the second step is reported as a block, not as an error", async (t) => {
  Object.assign(process.env, { NODE_ENV: "production" });
  const { migrate } = await import("drizzle-orm/libsql/migrator");
  const { openLocalDatabase } = await import("../src/identity/database");
  const { createFederation } = await import("../src/identity/federation");
  const { createIdentity } = await import("../src/identity/service");
  const { createFactors } = await import("../src/mfa/factors");
  const { user } = await import("../src/identity/schema");
  const config = { baseURL: "https://porto.example.test", secret: "test-only-secret-with-more-than-32-characters", ttl: 900, logoutUrls: [] };
  const directory = await mkdtemp(join(tmpdir(), "porto-limit-"));
  const db = await openLocalDatabase(`file:${join(directory, "test.db")}`);
  t.after(async () => {
    db.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const owner = { name: "Owner", email: "owner@example.test", password: "test-only-password-123" };
  await createIdentity(db, config).seed(() => owner);
  const { id } = (await db.select({ id: user.id }).from(user).get())!;
  await createFactors(db, config.secret).enroll(id);
  const federation = createFederation(db, config);
  const headers = { origin: config.baseURL, "x-forwarded-for": "203.0.113.7" };

  const first = await federation.signIn(new Request(`${config.baseURL}/sso/sign-in`, { method: "POST", headers }),
    { email: owner.email, password: owner.password, return_to: "/admin" });
  const cookie = first!.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  assert.match(cookie, /__Secure-/);
  const results = [];
  for (let attempt = 0; attempt < 4; attempt++) {
    results.push(await federation.verifySecondFactor(new Request(`${config.baseURL}/sso/second-factor`, {
      method: "POST", headers: { ...headers, cookie },
    }), { code: "not-six" }));
  }
  assert.deepEqual(results.slice(0, 3), Array(3).fill({ status: "invalid_code" }));
  const [last] = results.slice(3);
  assert.equal(last.status, "locked");
  assert.ok(last.status === "locked" && last.retryAfterSeconds > 0 && last.retryAfterSeconds <= 10);
});
