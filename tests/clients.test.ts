import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { decodeJwt } from "jose";
import { accessGrant, accessResource, oauthClientAccessResource } from "../src/access/schema";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation } from "../src/identity/federation";
import {
  oauthAccessToken, oauthClient, oauthClientResource, session as sessions, verification,
} from "../src/identity/federation-schema";
import { clientApi } from "../src/identity/http";
import { clientEditInput, validClientScopes } from "../src/identity/input";
import { authEvents } from "../src/identity/schema";
import { createIdentity } from "../src/identity/service";
import { adminLogin, withSecondFactor } from "./mfa-support";

const config = {
  baseURL: "http://localhost:3000",
  secret: "test-only-secret-with-more-than-32-characters",
  ttl: 900,
  logoutUrls: ["https://app.example.test/logout", "https://app.example.test/new-logout"],
};
const [logoutUrl, newLogoutUrl] = config.logoutUrls;
const mcpResource = "http://localhost:3333/mcp";
const password = "test-only-password-123";
const callback = "https://app.example.test/callback";
const verifier = "v".repeat(43);
const registration = {
  name: "Forum", redirectUris: [callback], allowedScopes: ["openid" as const],
  backchannelLogoutUri: logoutUrl, postLogoutRedirectUris: [] as string[],
};

// Two service instances over one database, as two function instances would be.
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "porto-clients-"));
  const url = `file:${join(dir, "test.db")}`;
  const db = await openLocalDatabase(url);
  const otherDb = await openLocalDatabase(url);
  t.after(async () => {
    db.$client.close();
    otherDb.$client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });

  const received: { url: string; aud: unknown; sub: unknown }[] = [];
  const receiver = { status: 204 };
  const send = (async (target: unknown, init?: RequestInit) => {
    const { aud, sub } = decodeJwt((init?.body as URLSearchParams).get("logout_token")!);
    received.push({ url: String(target), aud, sub });
    return new Response(null, { status: receiver.status });
  }) as typeof fetch;
  const notices = () => received.splice(0).map((notice) => `${notice.url} ${notice.aud}`).sort();

  function instance(database: typeof db) {
    const identity = createIdentity(database, config);
    const federation = createFederation(database, { ...config, mcp: { resource: mcpResource } }, send);
    return { identity, federation, api: clientApi(identity, federation.clients) };
  }
  const first = instance(db);
  const second = instance(otherDb);
  await first.identity.seed(() => ({ name: "Owner", email: "owner@example.test", password }));
  const login = async (email: string) => (await adminLogin(db, config, first.identity, email, password)).accessToken;
  const ownerToken = await login("owner@example.test");
  const ownerId = await first.identity.authenticate(`Bearer ${ownerToken}`);
  const createUser = (email: string, group: "member" | "community_admin" = "member") =>
    first.identity.create(ownerId, { name: email, email, password, group });
  const register = (overrides: Partial<Parameters<typeof first.federation.register>[1]> = {}) =>
    first.federation.register(ownerId, { ...registration, ...overrides });

  return { db, dir, first, second, ownerId, ownerToken, login, createUser, register, notices, receiver };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Instance = Fixture["first"];
type Client = { client_id: string; client_secret: string };

type CallOptions = { token?: string; body?: unknown; query?: string; instance?: Instance };

async function call(f: Fixture, operation: "list" | "get" | "edit" | "replaceSecret" | "remove", id = "", options: CallOptions = {}) {
  const { token = f.ownerToken, body, query = "", instance = f.first } = options;
  const request = new Request(`${config.baseURL}/api/admin/oidc/clients${query}`, {
    method: { list: "GET", get: "GET", edit: "PATCH", replaceSecret: "POST", remove: "DELETE" }[operation],
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = operation === "list" ? await instance.api.list(request) : await instance.api[operation](request, id);
  assert.equal(response.headers.get("cache-control"), "no-store", `${operation} ${response.status}`);
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : undefined };
}

async function edit(f: Fixture, client: Client, body: unknown, instance?: Instance) {
  const reply = await call(f, "edit", client.client_id, { body, instance });
  assert.equal(reply.status, 200, reply.text);
  return reply.body.client;
}

const authorizeUrl = (client: Client, scope: string, redirectUri: string) => new URL(`${config.baseURL}/oauth/authorize?${new URLSearchParams({
  client_id: client.client_id, redirect_uri: redirectUri, response_type: "code", scope, state: "s", nonce: "n",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
})}`);

/** One browser with one Porto session. */
function browser(f: Fixture, email: string) {
  let cookie = "";
  async function authorize(client: Client, { scope = "openid", redirectUri = callback, instance = f.first } = {}) {
    let response = await instance.federation.handle(new Request(authorizeUrl(client, scope, redirectUri), {
      headers: { accept: "text/html", ...(cookie ? { cookie } : {}) },
    }));
    const target = response.headers.get("location");
    let location = target ? new URL(target, config.baseURL) : undefined;
    if (location?.pathname === "/sso/sign-in") {
      response = (await instance.federation.signIn(new Request(location, { method: "POST", headers: { origin: config.baseURL } }),
        { email, password, oauth_query: location.search.slice(1) }))!;
      response = await withSecondFactor(f.db, config, instance.federation, email, response);
      cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
      location = new URL(response.headers.get("location")!, config.baseURL);
    }
    return { status: response.status, location, code: location?.searchParams.get("code") ?? null };
  }
  async function exchange(client: Client, code: string, { redirectUri = callback, instance = f.first } = {}) {
    const response = await instance.federation.handle(new Request(`${config.baseURL}/oauth/token`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}` },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri }),
    }));
    return { status: response.status, body: await response.json() as Record<string, string> };
  }
  return {
    authorize,
    exchange,
    async signIn(client: Client, options: { scope?: string; redirectUri?: string; instance?: Instance } = {}) {
      const { code, status } = await authorize(client, options);
      assert.ok(code, `no code (HTTP ${status})`);
      const exchanged = await exchange(client, code, options);
      assert.equal(exchanged.status, 200, exchanged.body.error);
      return { claims: decodeJwt(exchanged.body.id_token), accessToken: exchanged.body.access_token };
    },
    signOut: () => f.first.federation.handle(new Request(`${config.baseURL}/oauth/sign-out`, {
      method: "POST", headers: { cookie, origin: config.baseURL },
    })),
  };
}

async function userInfo(accessToken: string, instance: Instance) {
  const response = await instance.federation.handle(new Request(`${config.baseURL}/oauth/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}` },
  }));
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

const events = async (f: Fixture, clientId: string) => (await f.db.select().from(authEvents))
  .filter((event) => event.clientId === clientId);
const changes = async (f: Fixture, clientId: string) => (await events(f, clientId))
  .filter((event) => event.type.startsWith("client_") && event.type !== "client_sign_out");

async function addResource(f: Fixture, id: string, type: "application" | "api" = "application") {
  const now = new Date();
  await f.db.insert(accessResource).values({
    id, key: id, name: id, type, audience: type === "api" ? mcpResource : null, createdAt: now, updatedAt: now,
  });
}
const grant = (f: Fixture, resourceId: string, userId: string) =>
  f.db.insert(accessGrant).values({ id: randomUUID(), resourceId, userId, createdAt: new Date() });

test("client fields are validated and the scope rules depend on the client's kind", () => {
  for (const valid of [{ name: " Forum " }, { enabled: false }, { postLogoutRedirectUris: [] }, { accessResourceIds: [] }]) {
    assert.ok(clientEditInput.safeParse(valid).success, JSON.stringify(valid));
  }
  assert.deepEqual(clientEditInput.parse({ enabled: true }), { enabled: true }, "no defaults are added to an edit");
  for (const invalid of [
    {}, { name: " " }, { name: "n".repeat(101) }, { redirectUris: [] }, { redirectUris: ["https://a.example.test/#f"] },
    { redirectUris: ["http://a.example.test/callback"] }, { backchannelLogoutUri: "http://localhost/logout" },
    { allowedScopes: [] }, { allowedScopes: ["admin"] }, { accessResourceIds: ["a", "a"] }, { enabled: "false" },
    { resources: [mcpResource] }, { client_id: "other" }, { client_secret: "chosen" },
  ]) assert.equal(clientEditInput.safeParse(invalid).success, false, JSON.stringify(invalid));

  assert.ok(validClientScopes(false, ["openid", "entitlements"], ["a"]));
  assert.ok(validClientScopes(true, ["mcp:tools"], []));
  assert.equal(validClientScopes(false, ["profile"], []), false);
  assert.equal(validClientScopes(false, ["openid", "mcp:tools"], []), false);
  assert.equal(validClientScopes(false, ["mcp:tools"], []), false);
  assert.equal(validClientScopes(false, ["openid"], ["a"]), false);
  assert.equal(validClientScopes(true, ["openid"], []), false);
  assert.equal(validClientScopes(true, ["mcp:tools", "openid"], []), false);
  assert.equal(validClientScopes(true, ["mcp:tools"], ["a"]), false);
});

test("lists clients by name then ID in pages, and reads one, without any secret", async (t) => {
  const f = await fixture(t);
  await addResource(f, "forum");
  const beta = await f.register({ name: "Beta", allowedScopes: ["openid", "entitlements"], accessResourceIds: ["forum"] });
  const alpha = [await f.register({ name: "Alpha" }), await f.register({ name: "Alpha" })];
  const mcp = await f.register({ name: "Gamma", allowedScopes: ["mcp:tools"], resources: [mcpResource] });
  const expected = [...alpha.map((c) => c.client_id).sort(), beta.client_id, mcp.client_id];

  const all = await call(f, "list");
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.clients.map((c: { client_id: string }) => c.client_id), expected);
  assert.equal(all.body.nextCursor, null);

  const seen: string[] = [];
  let cursor: string | null = "";
  while (cursor !== null) {
    const page: Awaited<ReturnType<typeof call>> = await call(f, "list", "", { query: `?limit=1${cursor ? `&cursor=${cursor}` : ""}` });
    seen.push(...page.body.clients.map((c: { client_id: string }) => c.client_id));
    cursor = page.body.nextCursor;
  }
  assert.deepEqual(seen, expected);

  const one = await call(f, "get", beta.client_id);
  assert.equal(one.status, 200);
  const { createdAt, updatedAt, ...client } = one.body.client;
  assert.deepEqual(client, {
    client_id: beta.client_id, name: "Beta", enabled: true, redirectUris: [callback], postLogoutRedirectUris: [],
    backchannelLogoutUri: logoutUrl, allowedScopes: ["openid", "entitlements"], resources: [], accessResourceIds: ["forum"],
  });
  assert.ok(Date.parse(createdAt) && Date.parse(updatedAt));
  assert.deepEqual((await call(f, "get", mcp.client_id)).body.client.resources, [mcpResource]);

  const secrets = [beta, mcp, ...alpha].map((c) => c.client_secret);
  const hashes = (await f.db.select().from(oauthClient)).map((row) => row.clientSecret!);
  for (const value of [...secrets, ...hashes]) assert.ok(!all.text.includes(value) && !one.text.includes(value));

  for (const query of ["?limit=0", "?limit=101", "?limit=x", "?cursor=", "?cursor=bad", "?limit=1&limit=2", "?name=a"]) {
    assert.equal((await call(f, "list", "", { query })).status, 400, query);
  }
  for (const operation of ["get", "replaceSecret", "remove"] as const) {
    const reply = await call(f, operation, "missing");
    assert.equal(reply.status, 404, operation);
    assert.equal(reply.body.error.code, "client_not_found");
  }
  assert.equal((await call(f, "edit", "missing", { body: { name: "x" } })).status, 404);
});

test("the list returns 50 clients by default and accepts up to 100", async (t) => {
  const f = await fixture(t);
  for (let index = 0; index < 51; index++) await f.register();
  const page = await call(f, "list");
  assert.equal(page.body.clients.length, 50);
  assert.ok(page.body.nextCursor);
  assert.equal((await call(f, "list", "", { query: "?limit=100" })).body.clients.length, 51);
});

test("only a current owner or community_admin can use each operation", async (t) => {
  const f = await fixture(t);
  const client = await f.register();
  const admin = await f.createUser("admin@example.test", "community_admin");
  const token = await f.login("admin@example.test");
  assert.equal((await call(f, "list", "", { token })).status, 200);
  assert.equal((await call(f, "edit", client.client_id, { token, body: { name: "By admin" } })).status, 200);

  await f.first.identity.edit(f.ownerId, admin.id, { group: "member" });
  const before = await f.db.select().from(oauthClient);
  for (const [operation, body] of [["list"], ["get"], ["edit", { enabled: false }], ["replaceSecret"], ["remove"]] as const) {
    assert.equal((await call(f, operation, client.client_id, { token, body })).status, 403, operation);
    assert.equal((await call(f, operation, client.client_id, { token: "nope", body })).status, 401, operation);
  }
  await assert.rejects(() => f.first.federation.register(admin.id, registration));
  assert.deepEqual(await f.db.select().from(oauthClient), before, "a refused request changes nothing");
});

test("edits apply on the next request of every instance and are recorded by field name", async (t) => {
  const f = await fixture(t);
  const client = await f.register({ allowedScopes: ["openid", "profile"] });
  const page = browser(f, "owner@example.test");
  await page.signIn(client, { instance: f.second });
  const next = "https://app.example.test/next";

  const updated = await edit(f, client, {
    redirectUris: [next], name: "Renamed", postLogoutRedirectUris: [next], allowedScopes: ["openid"],
    backchannelLogoutUri: newLogoutUrl, enabled: true,
  });
  assert.deepEqual([updated.name, updated.redirectUris, updated.postLogoutRedirectUris, updated.allowedScopes, updated.backchannelLogoutUri],
    ["Renamed", [next], [next], ["openid"], newLogoutUrl]);
  assert.deepEqual((await call(f, "get", client.client_id, { instance: f.second })).body.client, updated);

  const removed = await page.authorize(client, { instance: f.second });
  assert.equal(removed.status, 400, "the removed URL is rejected");
  assert.equal(removed.location, undefined, "without a redirect");
  assert.equal((await page.authorize(client, { redirectUri: next, scope: "openid profile", instance: f.second }))
    .location?.searchParams.get("error"), "invalid_scope");
  await page.signIn(client, { redirectUri: next, instance: f.second });

  const recorded = await changes(f, client.client_id);
  assert.deepEqual(recorded.map((e) => e.type), ["client_registered", "client_updated"]);
  for (const event of recorded) {
    assert.deepEqual([event.actorId, event.targetType, event.targetId, event.source, event.outcome],
      [f.ownerId, "client", client.client_id, "admin_api", "success"]);
  }
  assert.equal(recorded[0].details, null);
  assert.deepEqual(recorded[1].details, { changedFields: "name,redirectUris,postLogoutRedirectUris,backchannelLogoutUri,allowedScopes" });

  await edit(f, client, { name: "Renamed", enabled: true });
  assert.equal((await changes(f, client.client_id)).length, 2, "nothing changed, nothing recorded");

  await f.notices();
  await page.signOut();
  assert.deepEqual(f.notices(), [`${newLogoutUrl} ${client.client_id}`], "the application is notified at its new URL");
});

test("an invalid edit is refused and changes nothing", async (t) => {
  const f = await fixture(t);
  await addResource(f, "forum");
  await addResource(f, "api", "api");
  const client = await f.register();
  const linked = await f.register({ allowedScopes: ["openid", "entitlements"], accessResourceIds: ["forum"] });
  const mcp = await f.register({ allowedScopes: ["mcp:tools"], resources: [mcpResource] });
  const before = await f.db.select().from(oauthClient);
  for (const [target, body] of [
    [client, {}],
    [client, { backchannelLogoutUri: "https://elsewhere.example.test/logout" }],
    [client, { redirectUris: ["http://app.example.test/callback"] }],
    [client, { allowedScopes: ["mcp:tools"] }],
    [client, { accessResourceIds: ["forum"] }],
    [linked, { allowedScopes: ["openid"] }],
    [linked, { accessResourceIds: ["api"] }],
    [linked, { accessResourceIds: ["forum", "missing"] }],
    [mcp, { allowedScopes: ["openid"] }],
    [mcp, { allowedScopes: ["openid", "entitlements"] }],
    [mcp, { accessResourceIds: ["forum"] }],
    [mcp, { resources: [] }],
  ] as const) {
    const reply = await call(f, "edit", target.client_id, { body });
    assert.equal(reply.status, 400, JSON.stringify(body));
    assert.equal(reply.body.error.code, "invalid_input");
  }
  assert.deepEqual(await f.db.select().from(oauthClient), before);
  assert.equal((await f.db.select().from(oauthClientAccessResource)).length, 1);
  assert.deepEqual((await edit(f, mcp, { name: "MCP", allowedScopes: ["mcp:tools"] })).resources, [mcpResource]);
});

test("every edit gives an older client the reference its ID token claims need", async (t) => {
  const f = await fixture(t);
  await addResource(f, "forum");
  await grant(f, "forum", f.ownerId);
  const client = await f.register({ allowedScopes: ["openid", "entitlements"], accessResourceIds: ["forum"] });
  await f.db.update(oauthClient).set({ metadata: { logoutUrl } }).where(eq(oauthClient.clientId, client.client_id));
  const updated = await edit(f, client, { name: "Forum" });
  assert.equal(updated.backchannelLogoutUri, logoutUrl);
  const { claims } = await browser(f, "owner@example.test").signIn(client, { scope: "openid entitlements" });
  assert.deepEqual(claims.entitlements, ["forum"]);
});

test("a replaced secret fails at once, keeps sessions and tokens, and is never exposed again", async (t) => {
  const f = await fixture(t);
  const lines: string[] = [];
  for (const level of ["log", "warn", "error"] as const) {
    t.mock.method(console, level, (...values: unknown[]) => { lines.push(values.join(" ")); });
  }
  const client = await f.register();
  const page = browser(f, "owner@example.test");
  const signedIn = await page.signIn(client);
  const { code } = await page.authorize(client);

  const reply = await call(f, "replaceSecret", client.client_id);
  assert.equal(reply.status, 201);
  assert.deepEqual(Object.keys(reply.body).sort(), ["client_id", "client_secret"]);
  const replaced = reply.body as Client;
  assert.notEqual(replaced.client_secret, client.client_secret);

  const old = await page.exchange(client, code!, { instance: f.second });
  assert.equal(old.body.error, "invalid_client");
  assert.equal((await page.exchange(replaced, code!, { instance: f.second })).status, 200);
  assert.equal((await userInfo(signedIn.accessToken, f.second)).status, 200);
  assert.deepEqual(f.notices(), []);

  const exposed = [
    (await call(f, "get", client.client_id)).text, (await call(f, "list")).text,
    JSON.stringify(await f.db.select().from(authEvents)), ...lines,
  ].join("\n");
  assert.ok(lines.length, "logs were captured");
  const [row] = await f.db.select().from(oauthClient);
  for (const value of [client.client_secret, replaced.client_secret, row.clientSecret!]) assert.ok(!exposed.includes(value));
  assert.deepEqual((await changes(f, client.client_id)).map((e) => e.type), ["client_registered", "client_secret_replaced"]);
});

test("disabling blocks authorization, code exchange and UserInfo on every instance, and enabling restores sign-in only", async (t) => {
  const f = await fixture(t);
  const client = await f.register();
  const other = await f.register({ name: "Other" });
  const page = browser(f, "owner@example.test");
  const issued = await page.signIn(client, { instance: f.second });
  const kept = await page.signIn(other);
  const { code } = await page.authorize(client, { instance: f.second });
  assert.equal((await userInfo(issued.accessToken, f.second)).status, 200);

  assert.equal((await edit(f, client, { enabled: false })).enabled, false);
  assert.deepEqual(f.notices(), [`${logoutUrl} ${client.client_id}`]);
  const refused = await page.authorize(client, { instance: f.second });
  assert.equal(refused.status, 400);
  assert.equal(refused.location, undefined);
  const exchanged = await page.exchange(client, code!, { instance: f.second });
  assert.ok(exchanged.status >= 400 && !exchanged.body.access_token);
  assert.ok((await userInfo(issued.accessToken, f.second)).status >= 400);
  assert.equal((await userInfo(kept.accessToken, f.second)).status, 200, "other clients are not affected");
  assert.equal((await page.signIn(other)).claims.aud, other.client_id);
  assert.equal((await f.db.select().from(sessions)).length, 1, "the Porto session stays open");

  assert.equal((await edit(f, client, { enabled: true })).enabled, true);
  assert.ok((await userInfo(issued.accessToken, f.second)).status >= 400, "an earlier token stays unusable");
  const late = await page.exchange(client, code!, { instance: f.second });
  assert.ok(late.status >= 400 && !late.body.access_token, "an earlier code stays unusable");
  const again = await page.signIn(client, { instance: f.second });
  assert.equal((await userInfo(again.accessToken, f.second)).status, 200);
  assert.deepEqual((await changes(f, client.client_id)).map((e) => e.type),
    ["client_registered", "client_disabled", "client_enabled"]);
});

test("a sign-in page opened before the client was disabled issues no code", async (t) => {
  const f = await fixture(t);
  const client = await f.register();
  const begun = await f.first.federation.handle(new Request(authorizeUrl(client, "openid", callback), { headers: { accept: "text/html" } }));
  const location = new URL(begun.headers.get("location")!, config.baseURL);
  await edit(f, client, { enabled: false }, f.second);
  const response = await f.first.federation.signIn(new Request(location, { method: "POST", headers: { origin: config.baseURL } }),
    { email: "owner@example.test", password, oauth_query: location.search.slice(1) });
  const target = response?.headers.get("location");
  assert.ok(!target || !new URL(target, config.baseURL).searchParams.has("code"));
  assert.equal((await f.db.select().from(verification)).length, 0);
});

test("a token recorded while the client was disabled does not survive enabling it", async (t) => {
  const f = await fixture(t);
  const client = await f.register();
  const issued = await browser(f, "owner@example.test").signIn(client);
  await edit(f, client, { enabled: false });
  // As an exchange already in flight when the client was disabled would leave it.
  await f.db.update(oauthAccessToken).set({ revoked: null });
  await edit(f, client, { enabled: true });
  assert.ok((await userInfo(issued.accessToken, f.first)).status >= 400);
});

test("unlinking a resource removes its key for that client only and notifies who was entitled through it", async (t) => {
  const f = await fixture(t);
  const member = await f.createUser("member@example.test");
  const bystander = await f.createUser("bystander@example.test");
  for (const id of ["forum", "git"]) await addResource(f, id);
  await grant(f, "forum", member.id);
  await grant(f, "git", member.id);
  await grant(f, "git", bystander.id);
  const scoped = { allowedScopes: ["openid" as const, "entitlements" as const] };
  const site = await f.register({ ...scoped, name: "Site", accessResourceIds: ["forum", "git"] });
  const lab = await f.register({ ...scoped, name: "Lab", accessResourceIds: ["forum"] });
  const page = browser(f, member.email);
  const options = { scope: "openid entitlements" };
  const siteSignIn = await page.signIn(site, options);
  const labSignIn = await page.signIn(lab, options);
  await browser(f, bystander.email).signIn(site, options);

  const updated = await edit(f, site, { accessResourceIds: ["git"], backchannelLogoutUri: newLogoutUrl });
  assert.deepEqual(updated.accessResourceIds, ["git"]);
  assert.deepEqual(f.notices(), [`${newLogoutUrl} ${site.client_id}`], "only the member, only this client, at its new URL");
  assert.deepEqual((await userInfo(siteSignIn.accessToken, f.second)).body.entitlements, ["git"]);
  assert.deepEqual((await userInfo(labSignIn.accessToken, f.second)).body.entitlements, ["forum"]);
  assert.deepEqual((await changes(f, site.client_id)).at(-1)!.details, { changedFields: "backchannelLogoutUri,accessResourceIds" });

  // The rule for a client already told about an access change: disabling sends its own notice once.
  await edit(f, site, { enabled: false });
  assert.deepEqual(f.notices(), [`${newLogoutUrl} ${site.client_id}`, `${newLogoutUrl} ${site.client_id}`], "both members");
  await edit(f, site, { enabled: true });
  await edit(f, site, { enabled: false });
  assert.deepEqual(f.notices(), [], "one disable notice per client sign-in");
  assert.deepEqual((await events(f, site.client_id)).filter((e) => e.type === "client_sign_out").map((e) => e.details?.reason).sort(),
    ["access_change", "client_disabled", "client_disabled"]);
});

test("removing the entitlements scope with its links notifies, and a failed notice keeps the change", async (t) => {
  const f = await fixture(t);
  await addResource(f, "forum");
  await grant(f, "forum", f.ownerId);
  const client = await f.register({ allowedScopes: ["openid", "entitlements"], accessResourceIds: ["forum"] });
  await browser(f, "owner@example.test").signIn(client, { scope: "openid entitlements" });
  f.receiver.status = 503;
  const updated = await edit(f, client, { allowedScopes: ["openid"], accessResourceIds: [] });
  assert.deepEqual([updated.allowedScopes, updated.accessResourceIds], [["openid"], []]);
  assert.deepEqual(f.notices(), [`${logoutUrl} ${client.client_id}`]);
  assert.equal((await events(f, client.client_id)).find((e) => e.type === "client_sign_out")?.outcome, "failure");
  assert.equal((await edit(f, client, { enabled: false })).enabled, false);
});

test("deleting a client notifies active sessions, removes its tokens and links, and keeps its history", async (t) => {
  const f = await fixture(t);
  await addResource(f, "forum");
  const client = await f.register({ allowedScopes: ["openid", "entitlements"], accessResourceIds: ["forum"] });
  const page = browser(f, "owner@example.test");
  const issued = await page.signIn(client, { instance: f.second });
  const { code } = await page.authorize(client);
  const mcp = await f.register({ name: "MCP", allowedScopes: ["mcp:tools"], resources: [mcpResource] });

  const reply = await call(f, "remove", client.client_id);
  assert.equal(reply.status, 204);
  assert.equal(reply.text, "");
  assert.deepEqual(f.notices(), [`${logoutUrl} ${client.client_id}`]);
  assert.equal((await call(f, "get", client.client_id, { instance: f.second })).status, 404);
  assert.equal((await page.authorize(client, { instance: f.second })).status, 400);
  assert.ok((await page.exchange(client, code!, { instance: f.second })).status >= 400);
  assert.ok((await userInfo(issued.accessToken, f.second)).status >= 400);
  assert.equal((await f.db.select().from(oauthAccessToken)).length, 0);
  assert.equal((await f.db.select().from(oauthClientAccessResource)).length, 0);
  assert.equal((await f.db.select().from(verification)).length, 0);

  const history = (await events(f, client.client_id)).map((e) => e.type);
  for (const type of ["client_registered", "federated_sign_in", "client_sign_out", "client_deleted"] as const) {
    assert.ok(history.includes(type), type);
  }
  await page.signOut();
  assert.deepEqual(f.notices(), []);

  assert.equal((await call(f, "remove", mcp.client_id)).status, 204);
  assert.equal((await f.db.select().from(oauthClientResource)).length, 0);
});
