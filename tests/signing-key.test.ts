import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { decodeProtectedHeader } from "jose";
import { openLocalDatabase } from "../src/identity/database";
import { federationAuth } from "../src/identity/federation-auth";
import { jwks } from "../src/identity/federation-schema";

const config = {
  baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900,
};

test("concurrent first signatures on two instances share one signing key", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "porto-signing-key-"));
  const url = `file:${join(directory, "test.db")}`;
  const databases = [await openLocalDatabase(url), await openLocalDatabase(url)];
  t.after(async () => {
    for (const db of databases) db.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(databases[0], { migrationsFolder: "drizzle" });
  const instances = databases.map((db) => federationAuth(db, config));
  const sign = async (index: number) => {
    const { token } = await instances[index % 2].api.signJWT({ body: { payload: { sub: String(index) } } });
    return decodeProtectedHeader(token).kid;
  };
  const kids = await Promise.all([0, 1, 2, 3, 4, 5].map(sign));
  const stored = await databases[0].select({ id: jwks.id, alg: jwks.alg }).from(jwks);
  assert.equal(stored.length, 1);
  assert.deepEqual(new Set([...kids, await sign(0)]), new Set([stored[0].id]));
  assert.equal(stored[0].alg, "RS256");
});
