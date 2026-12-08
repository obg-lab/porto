import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { SignJWT } from "jose";
import { openLocalDatabase } from "../src/identity/database";
import { createIdentity } from "../src/identity/service";
import { adminApi } from "../src/identity/http";

const config = {
  baseURL: "http://localhost:3000",
  secret: "test-only-secret-with-more-than-32-characters",
  ttl: 900,
};
const owner = { name: "Owner", email: "owner@example.test", password: "test-only-owner-password" };

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "porto-admin-"));
  const url = `file:${join(directory, "test.db")}`;
  const first = await openLocalDatabase(url);
  const second = await openLocalDatabase(url);
  t.after(async () => {
    first.$client.close();
    second.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(first, { migrationsFolder: "drizzle" });
  const service = createIdentity(first, config);
  return { service, api: adminApi(service), other: adminApi(createIdentity(second, config)) };
}

function request(method = "GET", token?: string, body?: unknown) {
  return new Request(`${config.baseURL}/api/admin`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("seed is idempotent and login works on a second instance without cookies", async (t) => {
  const { service, api, other } = await fixture(t);
  assert.equal(await service.seed(() => owner), true);
  assert.equal(await service.seed(() => assert.fail("seed must not read credentials again")), false);
  const login = await api.login(request("POST", undefined, ownerCredentials()));
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("set-cookie"), null);
  assert.equal(login.headers.get("cache-control"), "no-store");
  const { accessToken } = await login.json();
  const response = await other.list(request("GET", accessToken));
  assert.equal(response.status, 200);
  const { users } = await response.json();
  assert.equal(users.length, 1);
  assert.equal(users[0].group, "owner");
  assert.equal(users[0].email, owner.email);
  assert.equal(users[0].password, undefined);
});

function ownerCredentials() {
  return { email: owner.email, password: owner.password };
}

test("an owner creates a community admin and demotion revokes access on the next request", async (t) => {
  const { service, api, other } = await fixture(t);
  await service.seed(() => owner);
  const ownerToken = await loginToken(api, ownerCredentials());
  const admin = { ...owner, email: "admin@example.test", group: "community_admin" };
  const created = await api.create(request("POST", ownerToken, admin));
  assert.equal(created.status, 201);
  const { user } = await created.json();
  const token = await loginToken(api, { email: admin.email, password: admin.password });
  assert.equal((await other.list(request("GET", token))).status, 200);
  assert.equal((await api.edit(request("PATCH", ownerToken, { group: "member" }), user.id)).status, 200);
  assert.equal((await other.list(request("GET", token))).status, 403);
});

async function loginToken(api: ReturnType<typeof adminApi>, credentials: { email: string; password: string }) {
  const login = await api.login(request("POST", undefined, credentials));
  assert.equal(login.status, 200);
  return (await login.json()).accessToken as string;
}

test("the API rejects missing, invalid and expired tokens", async (t) => {
  const { service, api } = await fixture(t);
  await service.seed(() => owner);
  const token = await loginToken(api, ownerCredentials());
  const { users } = await (await api.list(request("GET", token))).json();
  const expired = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(users[0].id)
    .setIssuer(config.baseURL)
    .setAudience("porto-admin")
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) - 1)
    .sign(new TextEncoder().encode(config.secret));
  for (const invalid of [undefined, "not-a-jwt", expired]) {
    const response = await api.list(request("GET", invalid));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
  }
  assert.equal((await api.login(request("POST", undefined, { ...ownerCredentials(), password: "wrong" }))).status, 401);
});

test("a community admin manages non-owners but cannot grant or modify ownership", async (t) => {
  const { service, api, other } = await fixture(t);
  await service.seed(() => owner);
  const ownerToken = await loginToken(api, ownerCredentials());
  const ownerList = await api.list(request("GET", ownerToken));
  const ownerId = (await ownerList.json()).users[0].id;
  const admin = { ...owner, email: "admin@example.test", group: "community_admin" };
  const created = await api.create(request("POST", ownerToken, admin));
  const adminId = (await created.json()).user.id;
  const token = await loginToken(api, { email: admin.email, password: admin.password });

  assert.equal((await api.get(request("GET", token), ownerId)).status, 404);
  assert.equal((await api.edit(request("PATCH", token, { name: "Changed" }), ownerId)).status, 403);
  assert.equal((await api.remove(request("DELETE", token), ownerId)).status, 403);
  assert.equal((await api.create(request("POST", token, { ...admin, group: "owner" }))).status, 403);
  assert.equal((await api.edit(request("PATCH", token, { group: "owner" }), adminId)).status, 403);
  assert.equal((await api.remove(request("DELETE", token), adminId)).status, 403);
  assert.equal((await api.remove(request("DELETE", ownerToken), ownerId)).status, 403);
  assert.equal((await api.edit(request("PATCH", ownerToken, { group: "member" }), ownerId)).status, 403);

  const member = { ...owner, email: "member@example.test", group: "member" };
  const response = await api.create(request("POST", token, member));
  assert.equal(response.status, 201);
  const memberId = (await response.json()).user.id;
  assert.equal((await api.create(request("POST", token, { ...member, email: " MEMBER@example.test " }))).status, 409);
  assert.equal((await api.login(request("POST", undefined, { email: member.email, password: member.password }))).status, 403);
  assert.equal((await api.edit(request("PATCH", token, { group: "community_admin" }), memberId)).status, 200);
  const promoted = await loginToken(api, { email: member.email, password: member.password });
  const updated = await api.edit(request("PATCH", token, { name: "New name", email: "renamed@example.test" }), memberId);
  assert.equal(updated.status, 200);
  assert.equal((await (await api.get(request("GET", token), memberId)).json()).user.name, "New name");
  await loginToken(api, { email: "renamed@example.test", password: member.password });
  assert.equal((await api.remove(request("DELETE", token), memberId)).status, 204);
  assert.equal((await other.list(request("GET", promoted))).status, 401);
});

for (const operation of ["delete", "demote"] as const) {
  test(`concurrent owner ${operation} operations leave an owner`, async (t) => {
    const { service, api, other } = await fixture(t);
    await service.seed(() => owner);
    const tokenA = await loginToken(api, ownerCredentials());
    const ownerB = { ...owner, email: "second@example.test", group: "owner" };
    assert.equal((await api.create(request("POST", tokenA, ownerB))).status, 201);
    const tokenB = await loginToken(other, { email: ownerB.email, password: ownerB.password });
    const { users } = await (await api.list(request("GET", tokenA))).json();
    const idA = users.find((u: { email: string }) => u.email === owner.email).id;
    const idB = users.find((u: { email: string }) => u.email === ownerB.email).id;
    const mutate = (instance: typeof api, token: string, id: string) => operation === "delete"
      ? instance.remove(request("DELETE", token), id)
      : instance.edit(request("PATCH", token, { group: "member" }), id);
    const responses = await Promise.all([mutate(api, tokenA, idB), mutate(other, tokenB, idA)]);
    const success = operation === "delete" ? 204 : 200;
    const rejected = operation === "delete" ? 401 : 403;
    assert.deepEqual(responses.map((r) => r.status).sort(), [success, rejected]);
    const survivor = responses[0].status === success ? tokenA : tokenB;
    const remaining = await api.list(request("GET", survivor));
    assert.equal(remaining.status, 200);
    assert.equal((await remaining.json()).users.filter((u: { group: string }) => u.group === "owner").length, 1);
    assert.equal(await service.seed(() => assert.fail("seed must not restore a former owner")), false);
  });
}
