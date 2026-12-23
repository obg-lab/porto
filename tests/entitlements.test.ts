import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { entitledResourceKeys, entitlementChanges, entitlements, isEntitledToAudience } from "../src/access/entitlements";
import { accessGrant, accessResource, memberGroup, memberGroupMembership, oauthClientAccessResource } from "../src/access/schema";
import { openLocalDatabase } from "../src/identity/database";
import { oauthClient } from "../src/identity/federation-schema";
import { user } from "../src/identity/schema";

const now = new Date();
const audience = "https://mcp.example.test/mcp";

async function fixture(t: TestContext) {
  const db = await openLocalDatabase("file::memory:");
  t.after(() => db.$client.close());
  await migrate(db, { migrationsFolder: "drizzle" });
  const at = { createdAt: now, updatedAt: now };
  await db.insert(user).values(["ana", "caio", "owner"].map((id) => ({
    id, name: id, email: `${id}@example.test`, group: id === "owner" ? "owner" as const : "member" as const, ...at,
  })));
  await db.insert(accessResource).values([
    { id: "r-forum", key: "forum", name: "Fórum", type: "application", ...at },
    { id: "r-git", key: "oficina-git", name: "Laboratório de Git", type: "application", ...at },
    { id: "r-mcp", key: "mcp", name: "MCP", type: "api", audience, ...at },
  ]);
  await db.insert(memberGroup).values({ id: "g", name: "Oficina", ...at });
  await db.insert(oauthClient).values(["site", "other"].map((clientId) => ({ id: clientId, clientId, redirectUris: [] })));
  await db.insert(oauthClientAccessResource).values([
    { clientId: "site", resourceId: "r-forum" }, { clientId: "site", resourceId: "r-git" },
    { clientId: "other", resourceId: "r-git" },
  ]);
  return db;
}

test("entitlements come from direct and member group grants and stay limited to the client's resources", async (t) => {
  const db = await fixture(t);
  assert.deepEqual(await entitledResourceKeys(db, "ana", "site"), []);
  await db.insert(accessGrant).values([
    { id: "1", resourceId: "r-git", userId: "ana", createdAt: now },
    { id: "2", resourceId: "r-git", memberGroupId: "g", createdAt: now },
    { id: "3", resourceId: "r-forum", memberGroupId: "g", createdAt: now },
  ]);
  assert.deepEqual(await entitledResourceKeys(db, "ana", "site"), ["oficina-git"]);
  await db.insert(memberGroupMembership).values({ memberGroupId: "g", userId: "ana", createdAt: now });
  assert.deepEqual(await entitledResourceKeys(db, "ana", "site"), ["forum", "oficina-git"]);
  assert.deepEqual(await entitledResourceKeys(db, "ana", "other"), ["oficina-git"]);
  assert.deepEqual(await entitledResourceKeys(db, "caio", "site"), []);
  assert.deepEqual(await entitledResourceKeys(db, "owner", "site"), [], "an administrative role grants nothing");
  assert.equal((await entitlements(db, { userId: "ana" })).length, 2, "two grants for one resource are one entitlement");
});

test("an API entitlement matches the exact audience", async (t) => {
  const db = await fixture(t);
  assert.equal(await isEntitledToAudience(db, "ana", audience), false);
  await db.insert(accessGrant).values({ id: "1", resourceId: "r-mcp", userId: "ana", createdAt: now });
  assert.equal(await isEntitledToAudience(db, "ana", audience), true);
  assert.equal(await isEntitledToAudience(db, "ana", `${audience}/`), false);
  assert.equal(await isEntitledToAudience(db, "owner", audience), false);
});

test("the database rejects ambiguous and duplicate grants and invalid audiences", async (t) => {
  const db = await fixture(t);
  await assert.rejects(async () => db.insert(accessGrant).values({ id: "1", resourceId: "r-git", createdAt: now }));
  await assert.rejects(async () => db.insert(accessGrant).values({ id: "1", resourceId: "r-git", userId: "ana", memberGroupId: "g", createdAt: now }));
  await db.insert(accessGrant).values({ id: "1", resourceId: "r-git", userId: "ana", createdAt: now });
  await assert.rejects(async () => db.insert(accessGrant).values({ id: "2", resourceId: "r-git", userId: "ana", createdAt: now }));
  await assert.rejects(async () => db.insert(accessResource).values({ id: "x", key: "x", name: "x", type: "api", createdAt: now, updatedAt: now }));
});

test("losing one of two grants is not losing access", () => {
  const ana = { userId: "ana", resourceId: "r-git" };
  const caio = { userId: "caio", resourceId: "r-git" };
  assert.deepEqual(entitlementChanges([ana], [ana, caio]), { gained: [caio], lost: [] });
  assert.deepEqual(entitlementChanges([ana, caio], [ana]), { gained: [], lost: [caio] });
});
