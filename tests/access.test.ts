import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import type { Entitlement } from "../src/access/entitlements";
import { accessApi } from "../src/access/http";
import { memberGroupInput, resourceEditInput, resourceInput } from "../src/access/input";
import { accessGrant, accessResource, memberGroup, oauthClientAccessResource } from "../src/access/schema";
import { createAccess, uniqueConflict } from "../src/access/service";
import { openLocalDatabase } from "../src/identity/database";
import { oauthClient } from "../src/identity/federation-schema";
import { authEvents, user } from "../src/identity/schema";
import { createIdentity, type IdentityError } from "../src/identity/service";
import { adminLogin } from "./mfa-support";

const config = { baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900 };
const password = "test-only-account-password";
const mcpResource = "https://mcp.example.test/mcp";
const accessEvents = ["access_granted", "access_revoked", "member_group_joined", "member_group_left"] as const;

async function fixture(t: TestContext, options: { onAccessLost?: (lost: Entitlement[]) => Promise<void> } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "porto-access-"));
  const url = `file:${join(directory, "test.db")}`;
  const db = await openLocalDatabase(url);
  const second = await openLocalDatabase(url);
  t.after(async () => {
    db.$client.close();
    second.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const identity = createIdentity(db, config);
  await identity.seed(() => ({ name: "Owner", email: "owner@example.test", password }));
  const losses: Entitlement[][] = [];
  const settings = {
    mcpResource,
    onAccessLost: async (lost: Entitlement[]) => { losses.push(lost); await options.onAccessLost?.(lost); },
  };
  const api = accessApi(identity, createAccess(db, settings));
  const other = accessApi(createIdentity(second, config), createAccess(second, settings));
  const token = async (email: string) => (await adminLogin(db, config, identity, email, password)).accessToken;
  const ownerToken = await token("owner@example.test");
  const ownerId = await identity.authenticate(`Bearer ${ownerToken}`);
  const create = async (name: string, group: "community_admin" | "member") =>
    (await identity.create(ownerId, { name, group, email: `${name}@example.test`, password })).id;
  const adminId = await create("admin", "community_admin");
  const ana = await create("ana", "member");
  const caio = await create("caio", "member");
  const tokens = {
    owner: ownerToken,
    admin: await token("admin@example.test"),
    // A member cannot sign in to the administrative API, so demote an administrator holding a token.
    member: "",
  };
  const demoted = await create("demoted", "community_admin");
  tokens.member = await token("demoted@example.test");
  await identity.edit(ownerId, demoted, { group: "member" });
  return { db, api, other, tokens, losses, ids: { owner: ownerId, admin: adminId, ana, caio } };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function request(method: string, token?: string, body?: unknown, query = "") {
  return new Request(`${config.baseURL}/api/admin${query}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function expect(response: Promise<Response>, status: number, code?: string) {
  const result = await response;
  assert.equal(result.headers.get("cache-control"), "no-store");
  const body = result.status === 204 ? undefined : await result.json();
  assert.equal(result.status, status, JSON.stringify(body));
  if (code) assert.equal(body.error.code, code);
  return body;
}

async function scenario(f: Fixture) {
  const { api, tokens: { owner } } = f;
  const resource = (await expect(api.createResource(request("POST", owner, {
    key: "oficina-git", name: "Laboratório de Git", type: "application",
  })), 201)).resource;
  const group = (await expect(api.createMemberGroup(request("POST", owner, { name: "Oficina" })), 201)).memberGroup;
  const grant = async (target: { userId?: string; memberGroupId?: string }, token = owner) =>
    (await expect(api.createGrant(request("POST", token, { resourceId: resource.id, ...target })), 201)).grant;
  return { resource, group, grant };
}

const events = (f: Fixture) => f.db.select().from(authEvents).where(inArray(authEvents.type, [...accessEvents]));

test("resource input accepts only valid keys, HTTPS addresses, and an audience for APIs", () => {
  const base = { key: "forum", name: "Fórum", type: "application" };
  assert.ok(resourceInput.safeParse(base).success);
  assert.ok(resourceInput.safeParse({ ...base, key: "a".repeat(64), url: "https://forum.example.test/area" }).success);
  for (const change of [
    { key: "" }, { key: "a".repeat(65) }, { key: "Forum" }, { key: "a_b" }, { key: "a b" }, { key: "forum\n" },
    { name: " " }, { name: "a".repeat(101) }, { url: "http://forum.example.test" }, { url: "forum" },
    { audience: mcpResource }, { type: "api" }, { type: "page" }, { extra: true },
  ]) assert.equal(resourceInput.safeParse({ ...base, ...change }).success, false, JSON.stringify(change));
  assert.ok(resourceInput.safeParse({ ...base, type: "api", audience: mcpResource }).success);
  assert.ok(resourceEditInput.safeParse({ url: null }).success);
  for (const change of [{}, { key: "x" }, { type: "api" }, { audience: mcpResource }]) {
    assert.equal(resourceEditInput.safeParse(change).success, false, JSON.stringify(change));
  }
  assert.equal(memberGroupInput.safeParse({ name: "" }).success, false);
});

test("resources and member groups can be listed, read, changed, and deleted", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { admin } } = f;
  const created = (await expect(api.createResource(request("POST", admin, {
    key: "mcp", name: "MCP", type: "api", audience: mcpResource, url: "https://mcp.example.test/",
  })), 201)).resource;
  assert.deepEqual(created, {
    id: created.id, key: "mcp", name: "MCP", type: "api", url: "https://mcp.example.test/", audience: mcpResource,
  });
  const edited = { ...created, name: "Servidor MCP", url: null };
  assert.deepEqual(await expect(api.editResource(request("PATCH", admin, { name: "Servidor MCP", url: null }), created.id), 200), { resource: edited });
  assert.deepEqual(await expect(api.getResource(request("GET", admin), created.id), 200), { resource: edited });
  assert.deepEqual(await expect(api.listResources(request("GET", admin)), 200), { resources: [edited] });
  await expect(api.createResource(request("POST", admin, { key: "mcp", name: "x", type: "application" })), 409, "key_in_use");
  await expect(api.createResource(request("POST", admin, { key: "mcp2", name: "x", type: "api", audience: mcpResource })), 409, "audience_in_use");
  await expect(api.createResource(request("POST", admin, { key: "x", name: "x", type: "api", audience: "https://other.example.test/mcp" })), 400, "invalid_input");
  await expect(api.removeResource(request("DELETE", admin), created.id), 204);
  await expect(api.getResource(request("GET", admin), created.id), 404, "resource_not_found");
  await expect(api.removeResource(request("DELETE", admin), created.id), 404, "resource_not_found");

  const group = (await expect(api.createMemberGroup(request("POST", admin, { name: "Oficina" })), 201)).memberGroup;
  assert.deepEqual(group, { id: group.id, name: "Oficina" });
  const forum = (await expect(api.createMemberGroup(request("POST", admin, { name: "Fórum" })), 201)).memberGroup;
  await expect(api.createMemberGroup(request("POST", admin, { name: "Oficina" })), 409, "name_in_use");
  await expect(api.editMemberGroup(request("PATCH", admin, { name: "Oficina" }), forum.id), 409, "name_in_use");
  await expect(api.editMemberGroup(request("PATCH", admin, { name: "Oficina" }), group.id), 200);
  assert.deepEqual(await expect(api.listMemberGroups(request("GET", admin)), 200), { memberGroups: [forum, group] });
  assert.deepEqual(await expect(api.getMemberGroup(request("GET", admin), group.id), 200), { memberGroup: group });
  await expect(api.removeMemberGroup(request("DELETE", admin), forum.id), 204);
  await expect(api.getMemberGroup(request("GET", admin), forum.id), 404, "member_group_not_found");
});

test("nothing loses access because something else was deleted", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { owner }, ids } = f;
  const { resource, group, grant } = await scenario(f);
  const given = await grant({ memberGroupId: group.id });
  await expect(api.removeResource(request("DELETE", owner), resource.id), 409, "in_use");
  await expect(api.removeMemberGroup(request("DELETE", owner), group.id), 409, "in_use");
  await expect(api.removeGrant(request("DELETE", owner), given.id), 204);
  await expect(api.addMember(request("PUT", owner), group.id, ids.ana), 204);
  await expect(api.removeMemberGroup(request("DELETE", owner), group.id), 409, "in_use");

  await f.db.insert(oauthClient).values({ id: "site", clientId: "site", redirectUris: [] });
  await f.db.insert(oauthClientAccessResource).values({ clientId: "site", resourceId: resource.id });
  await expect(api.removeResource(request("DELETE", owner), resource.id), 409, "in_use");
});

test("grants and membership give access, explain it, and record history", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { admin }, ids, losses } = f;
  const { resource, group, grant } = await scenario(f);
  const direct = await grant({ userId: ids.ana }, admin);
  assert.deepEqual(direct, { id: direct.id, resourceId: resource.id, userId: ids.ana, memberGroupId: null });
  const shared = await grant({ memberGroupId: group.id }, admin);
  await expect(api.addMember(request("PUT", admin), group.id, ids.ana), 204);
  await expect(api.addMember(request("PUT", admin), group.id, ids.ana), 204);
  await expect(api.removeMember(request("DELETE", admin), group.id, ids.caio), 204);

  assert.deepEqual(await expect(api.userAccess(request("GET", admin), ids.ana), 200), { access: [{
    resource: { id: resource.id, key: "oficina-git", name: "Laboratório de Git" },
    entitled: true,
    reasons: [
      { type: "direct", grantId: direct.id },
      { type: "member_group", grantId: shared.id, memberGroup: { id: group.id, name: "Oficina" } },
    ],
  }] });
  const none = await expect(api.userAccess(request("GET", admin), ids.caio), 200);
  assert.deepEqual([none.access[0].entitled, none.access[0].reasons], [false, []]);
  assert.deepEqual((await expect(api.listMembers(request("GET", admin), group.id), 200)).users,
    [{ id: ids.ana, name: "ana", email: "ana@example.test", group: "member" }]);

  for (const [query, expected] of [
    ["", [direct.id, shared.id]], [`?userId=${ids.ana}`, [direct.id]], [`?memberGroupId=${group.id}`, [shared.id]],
    [`?resourceId=${resource.id}`, [direct.id, shared.id]], [`?userId=${ids.caio}`, []],
  ] as const) {
    const { grants } = await expect(api.listGrants(request("GET", admin, undefined, query)), 200);
    assert.deepEqual(grants.map((entry: { id: string }) => entry.id).sort(), [...expected].sort(), query);
  }
  await expect(api.listGrants(request("GET", admin, undefined, "?resource=x")), 400, "invalid_input");
  await expect(api.listGrants(request("GET", admin, undefined, "?resourceId=missing")), 404, "resource_not_found");

  await expect(api.removeGrant(request("DELETE", admin), direct.id), 204);
  assert.deepEqual(losses, [], "the member group still grants access");
  await expect(api.removeMember(request("DELETE", admin), group.id, ids.ana), 204);
  assert.deepEqual(losses, [[{ userId: ids.ana, resourceId: resource.id }]]);

  const history = (await events(f)).map(({ type, source, outcome, accountId, actorId, targetType, targetId, details }) =>
    ({ type, source, outcome, accountId, actorId, targetType, targetId, details }));
  const base = { source: "admin_api", outcome: "success", actorId: ids.admin };
  const onResource = { ...base, targetType: "resource", targetId: resource.id };
  const onGroup = { ...base, targetType: "member_group", targetId: group.id, accountId: ids.ana, details: { memberGroupId: group.id } };
  const order = (event: { type: string; accountId?: string | null }) => `${event.type}:${event.accountId}`;
  const byType = (a: Parameters<typeof order>[0], b: Parameters<typeof order>[0]) => order(a).localeCompare(order(b));
  assert.deepEqual(history.sort(byType), [
    { ...onResource, type: "access_granted", accountId: ids.ana, details: { grantId: direct.id, resourceId: resource.id } },
    { ...onResource, type: "access_granted", accountId: null, details: { grantId: shared.id, resourceId: resource.id, memberGroupId: group.id } },
    { ...onGroup, type: "member_group_joined" },
    { ...onResource, type: "access_revoked", accountId: ids.ana, details: { grantId: direct.id, resourceId: resource.id } },
    { ...onGroup, type: "member_group_left" },
  ].sort(byType));
});

test("a preview runs the same checks, saves nothing, and lists only real changes", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { owner, admin }, ids, losses } = f;
  const { resource, group, grant } = await scenario(f);
  const preview = "?dryRun=true";
  const ana = { userId: ids.ana, resourceId: resource.id };
  const none = { gained: [], lost: [], gainedTotal: 0, lostTotal: 0, otherAccounts: 0 };

  await expect(api.addMember(request("PUT", owner), group.id, ids.ana), 204);
  await expect(api.addMember(request("PUT", owner), group.id, ids.owner), 204);
  const body = { resourceId: resource.id, memberGroupId: group.id };
  assert.deepEqual(await expect(api.createGrant(request("POST", admin, body, preview)), 200),
    { ...none, gained: [ana], gainedTotal: 1, otherAccounts: 1 });
  assert.equal((await expect(api.listGrants(request("GET", owner)), 200)).grants.length, 0);
  const shared = await grant({ memberGroupId: group.id });
  await expect(api.createGrant(request("POST", admin, body, preview)), 409, "grant_exists");
  const direct = await grant({ userId: ids.ana });
  assert.deepEqual(await expect(api.removeGrant(request("DELETE", owner, undefined, preview), direct.id), 200), none);
  assert.deepEqual(await expect(api.removeMember(request("DELETE", owner, undefined, preview), group.id, ids.ana), 200), none);
  await expect(api.removeGrant(request("DELETE", owner), direct.id), 204);

  const recorded = (await events(f)).length;
  assert.deepEqual(await expect(api.removeGrant(request("DELETE", admin, undefined, preview), shared.id), 200),
    { ...none, lost: [ana], lostTotal: 1, otherAccounts: 1 });
  assert.deepEqual(await expect(api.removeMember(request("DELETE", admin, undefined, preview), group.id, ids.ana), 200),
    { ...none, lost: [ana], lostTotal: 1 });
  assert.deepEqual(await expect(api.addMember(request("PUT", admin, undefined, preview), group.id, ids.caio), 200),
    { ...none, gained: [{ userId: ids.caio, resourceId: resource.id }], gainedTotal: 1 });
  assert.deepEqual(await expect(api.addMember(request("PUT", admin, undefined, preview), group.id, ids.ana), 200), none);
  await expect(api.addMember(request("PUT", admin, undefined, preview), group.id, ids.owner), 404, "user_not_found");
  await expect(api.removeGrant(request("DELETE", admin, undefined, "?dryRun=yes"), shared.id), 400, "invalid_input");
  assert.equal((await events(f)).length, recorded);
  assert.deepEqual(losses, []);
  assert.equal((await expect(api.listGrants(request("GET", owner)), 200)).grants.length, 1);
  assert.equal((await expect(api.listMembers(request("GET", owner), group.id), 200)).users.length, 2);
});

test("a preview returns at most 100 entries in each list with the totals", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { owner } } = f;
  const { resource, group } = await scenario(f);
  await f.db.$client.execute(`insert into user (id, name, email, email_verified, "group", created_at, updated_at)
    with recursive n(i) as (select 1 union all select i + 1 from n where i < 105)
    select 'm' || i, 'm', 'm' || i || '@example.test', 0, 'member', 0, 0 from n`);
  await f.db.$client.execute({ sql: "insert into member_group_membership select ?, id, 0 from user where id like 'm%'", args: [group.id] });
  const result = await expect(api.createGrant(request("POST", owner, { resourceId: resource.id, memberGroupId: group.id }, "?dryRun=true")), 200);
  assert.deepEqual([result.gained.length, result.gainedTotal, result.lost.length, result.lostTotal], [100, 105, 0, 0]);
});

test("a member cannot use any operation", async (t) => {
  const f = await fixture(t);
  const { api, tokens, ids } = f;
  const { resource, group, grant } = await scenario(f);
  const { id } = await grant({ userId: ids.ana });
  const by = (method: string, body?: unknown, query?: string) => request(method, tokens.member, body, query);
  const calls = [
    () => api.listResources(by("GET")),
    () => api.createResource(by("POST", { key: "x", name: "x", type: "application" })),
    () => api.getResource(by("GET"), resource.id),
    () => api.editResource(by("PATCH", { name: "x" }), resource.id),
    () => api.removeResource(by("DELETE"), resource.id),
    () => api.listMemberGroups(by("GET")),
    () => api.createMemberGroup(by("POST", { name: "x" })),
    () => api.getMemberGroup(by("GET"), group.id),
    () => api.editMemberGroup(by("PATCH", { name: "x" }), group.id),
    () => api.removeMemberGroup(by("DELETE"), group.id),
    () => api.listMembers(by("GET"), group.id),
    () => api.addMember(by("PUT"), group.id, ids.ana),
    () => api.removeMember(by("DELETE"), group.id, ids.ana),
    () => api.listGrants(by("GET")),
    () => api.createGrant(by("POST", { resourceId: resource.id, userId: ids.caio })),
    () => api.createGrant(by("POST", { resourceId: resource.id, userId: ids.caio }, "?dryRun=true")),
    () => api.removeGrant(by("DELETE"), id),
    () => api.userAccess(by("GET"), ids.ana),
  ];
  for (const call of calls) await expect(call(), 403, "forbidden");
  await expect(api.listResources(request("GET")), 401, "unauthorized");
});

test("a community admin cannot see or affect owner accounts", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { admin, owner }, ids } = f;
  const { resource, group, grant } = await scenario(f);
  const given = await grant({ userId: ids.owner });
  await expect(api.addMember(request("PUT", owner), group.id, ids.owner), 204);
  for (const call of [
    () => api.addMember(request("PUT", admin), group.id, ids.owner),
    () => api.removeMember(request("DELETE", admin), group.id, ids.owner),
    () => api.createGrant(request("POST", admin, { resourceId: resource.id, userId: ids.owner })),
    () => api.listGrants(request("GET", admin, undefined, `?userId=${ids.owner}`)),
    () => api.userAccess(request("GET", admin), ids.owner),
  ]) await expect(call(), 404, "user_not_found");
  await expect(api.removeGrant(request("DELETE", admin), given.id), 404, "grant_not_found");
  assert.deepEqual(await expect(api.listMembers(request("GET", admin), group.id), 200), { users: [] });
  assert.deepEqual(await expect(api.listGrants(request("GET", admin)), 200), { grants: [] });
  assert.deepEqual(await expect(api.listGrants(request("GET", admin, undefined, `?resourceId=${resource.id}`)), 200), { grants: [] });
  assert.equal((await expect(api.listGrants(request("GET", owner)), 200)).grants.length, 1);
});

test("invalid and missing targets are rejected", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { owner }, ids } = f;
  const { resource, group } = await scenario(f);
  const post = (body: unknown) => api.createGrant(request("POST", owner, body));
  await expect(post({ resourceId: resource.id }), 400, "invalid_input");
  await expect(post({ resourceId: resource.id, userId: ids.ana, memberGroupId: group.id }), 400, "invalid_input");
  await expect(post({ resourceId: "missing", userId: ids.ana }), 404, "resource_not_found");
  await expect(post({ resourceId: resource.id, userId: "missing" }), 404, "user_not_found");
  await expect(post({ resourceId: resource.id, memberGroupId: "missing" }), 404, "member_group_not_found");
  await expect(api.addMember(request("PUT", owner), "missing", ids.ana), 404, "member_group_not_found");
  await expect(api.listMembers(request("GET", owner), "missing"), 404, "member_group_not_found");
  await expect(api.removeGrant(request("DELETE", owner), "missing"), 404, "grant_not_found");
  await expect(api.userAccess(request("GET", owner), "missing"), 404, "user_not_found");
});

test("a failing access-loss notice does not undo or fail the change", async (t) => {
  let committed: number | undefined;
  let context: Fixture | undefined;
  const f = context = await fixture(t, { async onAccessLost() {
    committed = (await context!.db.select().from(authEvents).where(eq(authEvents.type, "access_revoked"))).length;
    throw new Error("receiver down");
  } });
  const { grant } = await scenario(f);
  const { id } = await grant({ userId: f.ids.ana });
  await expect(f.api.removeGrant(request("DELETE", f.tokens.owner), id), 204);
  assert.equal(committed, 1, "the notice runs after the commit");
  assert.equal(f.losses.length, 1);
  assert.deepEqual(await expect(f.api.listGrants(request("GET", f.tokens.owner)), 200), { grants: [] });
});

test("concurrent duplicates from two instances return the documented conflict", async (t) => {
  const f = await fixture(t);
  const { api, other, tokens: { owner }, ids } = f;
  const { resource, group, grant } = await scenario(f);
  const race = async (run: (instance: typeof api) => Promise<Response>) => {
    const responses = await Promise.all([run(api), run(other)]);
    return Promise.all(responses.map(async (response) =>
      response.status === 409 ? (await response.json()).error.code : response.status));
  };
  const sorted = (values: unknown[]) => values.map(String).sort();
  assert.deepEqual(sorted(await race((a) => a.createResource(request("POST", owner, { key: "k", name: "k", type: "application" })))), ["201", "key_in_use"]);
  assert.deepEqual(sorted(await race((a) => a.createMemberGroup(request("POST", owner, { name: "G" })))), ["201", "name_in_use"]);
  assert.deepEqual(sorted(await race((a) => a.createGrant(request("POST", owner, { resourceId: resource.id, userId: ids.ana })))), ["201", "grant_exists"]);
  assert.deepEqual(await race((a) => a.addMember(request("PUT", owner), group.id, ids.caio)), [204, 204]);
  const { id } = await grant({ memberGroupId: group.id });
  assert.deepEqual(sorted(await race((a) => a.removeGrant(request("DELETE", owner), id))), ["204", "404"]);
  const counts = (await events(f)).map((event) => event.type).sort();
  assert.deepEqual(counts, ["access_granted", "access_granted", "access_revoked", "member_group_joined"]);
});

test("a unique violation that gets past the checks still maps to the documented conflict", async (t) => {
  const { db } = await fixture(t);
  const at = { createdAt: new Date(), updatedAt: new Date() };
  const duplicate = async (insert: () => PromiseLike<unknown>) => {
    await insert();
    try {
      await insert();
    } catch (error) {
      return (uniqueConflict(error) as IdentityError).code;
    }
    assert.fail("the database accepted a duplicate");
  };
  let id = 0;
  assert.equal(await duplicate(() => db.insert(accessResource).values({ id: `r${++id}`, key: "k", name: "k", type: "application", ...at })), "key_in_use");
  assert.equal(await duplicate(() => db.insert(memberGroup).values({ id: `g${++id}`, name: "G", ...at })), "name_in_use");
  assert.equal(await duplicate(() => db.insert(accessGrant).values({ id: `a${++id}`, resourceId: "r1", memberGroupId: "g3", createdAt: new Date() })), "grant_exists");
});

test("a saved change reports who it gave access to and took it from, and REST answers do not change", async (t) => {
  const f = await fixture(t);
  const { api, tokens: { owner }, ids } = f;
  const access = createAccess(f.db);
  const { resource, group } = await scenario(f);
  const pair = (userId: string) => ({ userId, resourceId: resource.id });
  const nothing = { gained: [], lost: [], gainedTotal: 0, lostTotal: 0, otherAccounts: 0 };

  assert.deepEqual((await access.addMember(ids.owner, group.id, ids.ana)).changes, nothing);
  const granted = await access.createGrant(ids.owner, { resourceId: resource.id, memberGroupId: group.id });
  assert.deepEqual(granted.changes, { ...nothing, gained: [pair(ids.ana)], gainedTotal: 1 });
  assert.deepEqual((await access.addMember(ids.owner, group.id, ids.caio)).changes,
    { ...nothing, gained: [pair(ids.caio)], gainedTotal: 1 });
  assert.deepEqual((await access.addMember(ids.owner, group.id, ids.caio)).changes, nothing, "already a member");
  assert.deepEqual((await access.removeMember(ids.owner, group.id, ids.caio)).changes,
    { ...nothing, lost: [pair(ids.caio)], lostTotal: 1 });
  assert.deepEqual((await access.removeGrant(ids.owner, granted.value!.id)).changes,
    { ...nothing, lost: [pair(ids.ana)], lostTotal: 1 });

  // An owner is only counted for a community_admin, after saving as in the preview.
  await access.addMember(ids.owner, group.id, ids.owner);
  const reviewed = (await access.createGrant(ids.admin, { resourceId: resource.id, memberGroupId: group.id }, true)).preview;
  const saved = await access.createGrant(ids.admin, { resourceId: resource.id, memberGroupId: group.id });
  assert.deepEqual(saved.changes, { ...nothing, gained: [pair(ids.ana)], gainedTotal: 1, otherAccounts: 1 });
  assert.deepEqual(saved.changes, reviewed);

  const response = await expect(api.createGrant(request("POST", owner, { resourceId: resource.id, userId: ids.caio })), 201);
  assert.deepEqual(Object.keys(response), ["grant"]);
});

test("member groups of many accounts are read at once, without hidden accounts", async (t) => {
  const f = await fixture(t);
  const { ids } = f;
  const access = createAccess(f.db);
  const zeta = await access.createMemberGroup(ids.owner, { name: "Zeta" });
  const alfa = await access.createMemberGroup(ids.owner, { name: "Alfa" });
  for (const [group, userId] of [[zeta, ids.ana], [alfa, ids.ana], [zeta, ids.caio], [alfa, ids.owner]] as const) {
    await access.addMember(ids.owner, group.id, userId);
  }

  const everyone = [ids.ana, ids.caio, ids.owner, ids.admin, "missing"];
  const forOwner = await access.membershipsOf(ids.owner, everyone);
  assert.deepEqual(forOwner.get(ids.ana), [{ id: alfa.id, name: "Alfa" }, { id: zeta.id, name: "Zeta" }]);
  assert.deepEqual(forOwner.get(ids.owner), [{ id: alfa.id, name: "Alfa" }]);
  assert.equal(forOwner.get(ids.admin), undefined);
  const forAdmin = await access.membershipsOf(ids.admin, everyone);
  assert.equal(forAdmin.get(ids.owner), undefined);
  assert.deepEqual(forAdmin.get(ids.caio), [{ id: zeta.id, name: "Zeta" }]);
  assert.equal((await access.membershipsOf(ids.owner, [])).size, 0);
  await assert.rejects(access.membershipsOf(ids.ana, everyone), { code: "forbidden" });
});

test("accounts without any access are counted, and hidden blockers of a deletion too", async (t) => {
  const f = await fixture(t);
  const { ids } = f;
  const access = createAccess(f.db);
  const { resource, group } = await scenario(f);
  const all = (await f.db.select({ id: user.id }).from(user)).length;
  assert.equal(await access.accountsWithoutAccess(ids.owner), all);
  assert.equal(await access.accountsWithoutAccess(ids.admin), all - 1);

  await access.createGrant(ids.owner, { resourceId: resource.id, userId: ids.ana });
  await access.addMember(ids.owner, group.id, ids.caio);
  assert.equal(await access.accountsWithoutAccess(ids.owner), all - 1, "a group without grants gives nothing");
  await access.createGrant(ids.owner, { resourceId: resource.id, memberGroupId: group.id });
  await access.addMember(ids.owner, group.id, ids.owner);
  await access.createGrant(ids.owner, { resourceId: resource.id, userId: ids.owner });
  assert.equal(await access.accountsWithoutAccess(ids.owner), all - 3);
  assert.equal(await access.accountsWithoutAccess(ids.admin), all - 3);

  assert.equal(await access.hiddenBlockers(ids.owner, { resourceId: resource.id }), 0);
  assert.equal(await access.hiddenBlockers(ids.admin, { resourceId: resource.id }), 1);
  assert.equal(await access.hiddenBlockers(ids.admin, { memberGroupId: group.id }), 1);
  await assert.rejects(access.accountsWithoutAccess(ids.ana), { code: "forbidden" });
  assert.equal(access.mcpResource, undefined);
  assert.equal(createAccess(f.db, { mcpResource }).mcpResource, mcpResource);
});
