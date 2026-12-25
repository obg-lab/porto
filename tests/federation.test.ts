import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { createLocalJWKSet, decodeJwt, jwtVerify } from "jose";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation } from "../src/identity/federation";
import { clientRegistrationApi } from "../src/identity/http";
import { createIdentity } from "../src/identity/service";
import { getRuntime } from "../src/identity/runtime";
import { createAccess } from "../src/access/service";
import { authEvents, user } from "../src/identity/schema";
import { adminLogin, currentCode, withSecondFactor } from "./mfa-support";
import { eq } from "drizzle-orm";
import { accessGrant, accessResource, memberGroup, memberGroupMembership, oauthClientAccessResource } from "../src/access/schema";
import { oauthClient, session } from "../src/identity/federation-schema";

const config = {
  baseURL: "http://localhost:3000",
  secret: "test-only-secret-with-more-than-32-characters",
  ttl: 900,
  logoutUrls: ["https://forum.example.test/logout"],
};
const owner = { name: "Owner", email: "owner@example.test", password: "test-only-owner-password" };

async function fixture(t: TestContext, send?: typeof fetch, mcpResource?: string) {
  const dir = await mkdtemp(join(tmpdir(), "porto-oidc-"));
  const db = await openLocalDatabase(`file:${join(dir, "test.db")}`);
  t.after(async () => {
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const identity = createIdentity(db, config, { onRemove: (tx, userId) => federation.prepareAccountRemoval(tx, userId) });
  await identity.seed(() => owner);
  const ownerId = (await db.select({ id: user.id }).from(user).where(eq(user.email, owner.email)).get())!.id;
  const federation = createFederation(db, { ...config, mcp: mcpResource ? { resource: mcpResource } : undefined }, send);
  const input = {
    name: "Forum",
    redirectUris: ["https://forum.example.test/callback"],
    allowedScopes: ["openid" as const],
    backchannelLogoutUri: config.logoutUrls[0],
    postLogoutRedirectUris: [],
  };
  return { db, url: `file:${join(dir, "test.db")}`, federation, identity, ownerId, input };
}

test("a linked client receives a signed access token for its MCP resource", async (t) => {
  const resource = "http://localhost:3333/mcp";
  const { db, federation, identity, ownerId, input } = await fixture(t, undefined, resource);
  const client = await federation.register(ownerId, { ...input, allowedScopes: ["mcp:tools"], resources: [resource] });
  const metadata = await (await federation.oauthDiscovery(new Request(`${config.baseURL}/.well-known/oauth-authorization-server`))).json();
  assert.equal(metadata.issuer, config.baseURL);
  assert.equal(metadata.jwks_uri, `${config.baseURL}/oauth/jwks`);
  assert.ok(metadata.scopes_supported.includes("mcp:tools"));
  const verifier = "v".repeat(43);
  const authorize = new URL(metadata.authorization_endpoint);
  authorize.search = new URLSearchParams({
    client_id: client.client_id, redirect_uri: input.redirectUris[0], response_type: "code", scope: "mcp:tools",
    resource, state: "mcp-test", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  async function signIn(email: string) {
    const begun = await federation.handle(new Request(authorize, { headers: { accept: "text/html" } }));
    assert.equal(begun.status, 302);
    const loginUrl = new URL(begun.headers.get("location")!, config.baseURL);
    assert.equal(loginUrl.pathname, "/sso/sign-in");
    const login = await federation.signIn(new Request(loginUrl, { method: "POST", headers: { origin: config.baseURL } }),
      { email, password: owner.password, oauth_query: loginUrl.search.slice(1) });
    assert.equal(login?.status, 302);
    const callback = new URL(login!.headers.get("location")!);
    assert.equal(callback.searchParams.get("state"), "mcp-test");
    const code = callback.searchParams.get("code");
    assert.ok(code);
    return code;
  }
  const exchange = (code: string, target: string, codeVerifier = verifier) => federation.handle(new Request(metadata.token_endpoint, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}` },
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: codeVerifier, redirect_uri: input.redirectUris[0], resource: target }),
  }));
  const duplicate = new URL(authorize);
  duplicate.searchParams.append("resource", resource);
  assert.deepEqual(await (await federation.handle(new Request(duplicate))).json(), { error: "invalid_target" });
  const denied = await identity.create(ownerId, { ...owner, email: "admin-no-mcp@example.test", group: "community_admin" });
  const deniedResult = await exchange(await signIn(denied.email), resource);
  assert.equal(deniedResult.status, 400);
  assert.equal((await deniedResult.json()).error, "access_denied");
  const ungranted = await exchange(await signIn(owner.email), resource);
  assert.equal(ungranted.status, 400, "an owner without a grant gets no token");
  const refused = await ungranted.json();
  assert.equal(refused.error, "access_denied");
  assert.equal(refused.access_token, undefined);
  await addResource(db, "mcp", { type: "api", audience: resource });
  await addMemberGroup(db, "mcp-users", [denied.id]);
  await grant(db, "mcp", { memberGroupId: "mcp-users" });
  assert.equal((await exchange(await signIn(denied.email), resource)).status, 200, "a group grant allows the token");
  await grant(db, "mcp", { userId: ownerId });
  const code = await signIn(owner.email);
  assert.equal((await exchange(code, "https://other.example.test/mcp")).status, 400);
  const invalidPkce = await exchange(code, resource, "x".repeat(43));
  assert.equal(invalidPkce.status, 400);
  const validCode = await signIn(owner.email);
  const result = await exchange(validCode, resource);
  assert.equal(result.status, 200);
  const tokens = await result.json();
  assert.equal(tokens.id_token, undefined);
  const jwks = await federation.handle(new Request(metadata.jwks_uri));
  assert.equal(jwks.status, 200);
  const keySet = await jwks.json();
  const legacyKeys = await federation.handle(new Request(`${config.baseURL}/oauth/jwks.json`));
  assert.equal(legacyKeys.status, 200);
  assert.deepEqual(await legacyKeys.json(), keySet);
  const { payload, protectedHeader } = await jwtVerify(tokens.access_token, createLocalJWKSet(keySet), {
    algorithms: ["RS256"], issuer: config.baseURL, audience: resource, typ: "at+jwt",
  });
  assert.equal(protectedHeader.typ, "at+jwt");
  assert.equal(payload.aud, resource);
  assert.equal(payload.sub, ownerId);
  assert.equal(payload.client_id, client.client_id);
  assert.equal(payload.scope, "mcp:tools");
  assert.ok(payload.jti);
  assert.ok(payload.exp! - payload.iat! <= 300);
  await assert.rejects(() => identity.authenticate(`Bearer ${tokens.access_token}`));
  assert.equal((await exchange(validCode, resource)).status, 400);
  const pending = await signIn(owner.email);
  await db.delete(accessGrant).where(eq(accessGrant.userId, ownerId));
  assert.equal((await (await exchange(pending, resource)).json()).error, "access_denied", "removal applies at the next exchange");
});

const now = new Date();
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Db = Fixture["db"];
type Client = { client_id: string; client_secret: string };

async function addResource(db: Db, id: string, extra: { type?: "application" | "api"; audience?: string } = {}) {
  await db.insert(accessResource).values({
    id, key: id, name: id, type: extra.type ?? "application", audience: extra.audience, createdAt: now, updatedAt: now,
  });
}

async function addMemberGroup(db: Db, id: string, userIds: string[]) {
  await db.insert(memberGroup).values({ id, name: id, createdAt: now, updatedAt: now });
  await db.insert(memberGroupMembership).values(userIds.map((userId) => ({ memberGroupId: id, userId, createdAt: now })));
}

async function grant(db: Db, resourceId: string, target: { userId?: string; memberGroupId?: string }) {
  await db.insert(accessGrant).values({ id: randomUUID(), resourceId, ...target, createdAt: now });
}

const verifier = "v".repeat(43);

// One browser: it keeps the Porto session cookie between clients.
function browser({ db, federation, input }: Fixture, email: string) {
  let cookie = "";
  return {
    get cookie() {
      return cookie;
    },
    async signIn(client: Client, scope = "openid entitlements") {
      const url = new URL(`${config.baseURL}/oauth/authorize`);
      url.search = new URLSearchParams({
        client_id: client.client_id, redirect_uri: input.redirectUris[0], response_type: "code", scope, state: "s",
        nonce: "n", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      }).toString();
      let response = await federation.handle(new Request(url, { headers: { accept: "text/html", ...(cookie ? { cookie } : {}) } }));
      let location = new URL(response.headers.get("location")!, config.baseURL);
      if (location.pathname === "/sso/sign-in") {
        response = (await federation.signIn(new Request(location, { method: "POST", headers: { origin: config.baseURL } }),
          { email, password: owner.password, oauth_query: location.search.slice(1) }))!;
        response = await withSecondFactor(db, config, federation, email, response);
        cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
        location = new URL(response.headers.get("location")!, config.baseURL);
      }
      const code = location.searchParams.get("code");
      assert.ok(code, `no code: ${location.searchParams.get("error")}`);
      const exchanged = await federation.handle(new Request(`${config.baseURL}/oauth/token`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}` },
        body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: input.redirectUris[0] }),
      }));
      assert.equal(exchanged.status, 200);
      const tokens = await exchanged.json() as { id_token: string; access_token: string };
      const userinfo = async () => (await federation.handle(new Request(`${config.baseURL}/oauth/userinfo`, {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      }))).json() as Promise<Record<string, unknown>>;
      return { claims: decodeJwt(tokens.id_token), userinfo };
    },
    async signOut() {
      return federation.handle(new Request(`${config.baseURL}/oauth/sign-out`, {
        method: "POST", headers: { cookie, origin: config.baseURL },
      }));
    },
  };
}

// Records who received a logout token and lets a test make the receiver fail.
function receiver() {
  const received: { aud: unknown; sub: unknown; sid: unknown }[] = [];
  const state = { status: 204 };
  const send = (async (_url: unknown, init?: RequestInit) => {
    const { aud, sub, sid } = decodeJwt((init?.body as URLSearchParams).get("logout_token")!);
    received.push({ aud, sub, sid });
    return new Response(null, { status: state.status });
  }) as typeof fetch;
  return { received, state, send, audiences: () => received.splice(0).map(({ aud }) => aud).sort() };
}

const member = { ...owner, email: "member@example.test", group: "member" as const };

async function accessFixture(t: TestContext, send?: typeof fetch) {
  const context = await fixture(t, send);
  const { db, federation, identity, ownerId, input } = context;
  const { id: memberId } = await identity.create(ownerId, member);
  for (const id of ["forum", "git"]) await addResource(db, id);
  const register = (name: string, accessResourceIds: string[]) => federation.register(ownerId, {
    ...input, name, allowedScopes: ["openid", "entitlements"], accessResourceIds,
  });
  return { ...context, memberId, register, site: await register("Site", ["forum"]), lab: await register("Lab", ["git"]) };
}

test("each client receives only its own entitlement keys, current in UserInfo", async (t) => {
  const context = await accessFixture(t);
  const { db, federation, memberId, site, lab } = context;
  for (const path of ["openid-configuration", "oauth-authorization-server"]) {
    const request = new Request(`${config.baseURL}/.well-known/${path}`);
    const metadata = await (await (path === "openid-configuration" ? federation.discovery(request) : federation.oauthDiscovery(request))).json();
    assert.ok(metadata.scopes_supported.includes("entitlements"), path);
    if (metadata.claims_supported) assert.ok(metadata.claims_supported.includes("entitlements") && metadata.claims_supported.includes("email"));
  }
  const page = browser(context, member.email);
  const empty = await page.signIn(site);
  assert.deepEqual(empty.claims.entitlements, []);
  assert.deepEqual((await empty.userinfo()).entitlements, []);
  assert.equal(empty.claims.group, undefined);

  await grant(db, "forum", { userId: memberId });
  await addMemberGroup(db, "workshop", [memberId]);
  await grant(db, "git", { memberGroupId: "workshop" });
  const forum = await page.signIn(site);
  const git = await page.signIn(lab);
  assert.deepEqual(forum.claims.entitlements, ["forum"]);
  assert.deepEqual((await forum.userinfo()).entitlements, ["forum"]);
  assert.deepEqual(git.claims.entitlements, ["git"]);
  assert.deepEqual((await git.userinfo()).entitlements, ["git"]);

  await db.delete(accessGrant).where(eq(accessGrant.resourceId, "forum"));
  assert.deepEqual((await forum.userinfo()).entitlements, [], "UserInfo is calculated on each request");
  assert.deepEqual(forum.claims.entitlements, ["forum"], "the issued ID token cannot change");

  const plain = await page.signIn(lab, "openid");
  assert.equal("entitlements" in plain.claims, false);
  assert.equal("entitlements" in await plain.userinfo(), false);

  const unscoped = await context.federation.register(context.ownerId, context.input);
  const refused = await federation.handle(new Request(`${config.baseURL}/oauth/authorize?${new URLSearchParams({
    client_id: unscoped.client_id, redirect_uri: context.input.redirectUris[0], response_type: "code",
    scope: "openid entitlements", state: "s", code_challenge: "c".repeat(43), code_challenge_method: "S256",
  })}`, { headers: { accept: "text/html", cookie: page.cookie } }));
  assert.equal(new URL(refused.headers.get("location")!, config.baseURL).searchParams.get("error"), "invalid_scope");

  // A client registered before the metadata held its ID must get nothing rather than another's keys.
  await db.update(oauthClient).set({ metadata: { logoutUrl: config.logoutUrls[0] } }).where(eq(oauthClient.clientId, lab.client_id));
  const legacy = await page.signIn(lab);
  assert.deepEqual(legacy.claims.entitlements, []);
});

test("registration links only existing application resources to clients with the entitlements scope", async (t) => {
  const { db, federation, identity, input } = await fixture(t);
  await addResource(db, "forum");
  await addResource(db, "api", { type: "api", audience: "https://mcp.example.test/mcp" });
  const { accessToken } = await adminLogin(db, config, identity, owner.email, owner.password);
  const register = clientRegistrationApi(identity, federation);
  const send = (body: unknown) => register(new Request(`${config.baseURL}/api/admin/oidc/clients`, {
    method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  const scoped = { ...input, allowedScopes: ["openid", "profile", "email", "entitlements"] };
  for (const invalid of [
    { ...input, accessResourceIds: ["forum"] },
    { ...scoped, accessResourceIds: ["missing"] },
    { ...scoped, accessResourceIds: ["api"] },
    { ...scoped, accessResourceIds: ["forum", "forum"] },
    { ...scoped, accessResourceIds: ["forum", "missing"] },
  ]) assert.equal((await send(invalid)).status, 400, JSON.stringify(invalid.accessResourceIds));
  assert.equal((await db.select().from(oauthClient)).length, 0, "a rejected registration stores nothing");
  assert.equal((await send({ ...input, accessResourceIds: [] })).status, 201);
  const created = await send({ ...scoped, accessResourceIds: ["forum"] });
  assert.equal(created.status, 201);
  const { client_id } = await created.json();
  assert.deepEqual(await db.select().from(oauthClientAccessResource), [{ clientId: client_id, resourceId: "forum" }]);
});

test("losing access notifies linked clients once per sign-in and keeps the Porto session", async (t) => {
  const logout = receiver();
  const context = await accessFixture(t, logout.send);
  const { db, federation, memberId, site, lab } = context;
  const lost = [{ userId: memberId, resourceId: "forum" }];
  const deliveries = async () => (await db.select().from(authEvents)).filter((event) => event.type === "client_sign_out")
    .map((event) => `${event.clientId === site.client_id ? "site" : "lab"}:${event.outcome}:${event.details?.reason ?? "sign_out"}`).sort();
  const page = browser(context, member.email);
  await page.signIn(site);
  await page.signIn(lab);

  await federation.notifyAccessLost(lost);
  assert.deepEqual(logout.audiences(), [site.client_id]);
  await federation.notifyAccessLost(lost);
  assert.deepEqual(logout.audiences(), [], "an already notified client is not notified again");
  assert.deepEqual(await deliveries(), ["site:success:access_change"]);
  assert.equal((await db.select().from(session)).length, 1, "the Porto session stays open");

  await page.signIn(site);
  logout.state.status = 503;
  await federation.notifyAccessLost(lost);
  assert.deepEqual(logout.audiences(), [site.client_id], "signing in again makes the client notifiable");
  await federation.notifyAccessLost(lost);
  assert.deepEqual(logout.audiences(), [], "one attempt per client session");
  assert.deepEqual(await deliveries(), ["site:failure:access_change", "site:success:access_change"]);

  logout.state.status = 204;
  assert.equal((await page.signOut()).status, 200);
  assert.deepEqual(logout.audiences(), [site.client_id, lab.client_id].sort());
  await page.signOut();
  assert.deepEqual(logout.audiences(), [], "a retried sign-out is not delivered twice");
  assert.deepEqual(await deliveries(), [
    "lab:success:sign_out", "site:failure:access_change", "site:success:access_change", "site:success:sign_out",
  ]);
});

test("a second sign-in within the same second is still notified", async (t) => {
  const logout = receiver();
  const context = await accessFixture(t, logout.send);
  const { db, federation, memberId, site } = context;
  const lost = [{ userId: memberId, resourceId: "forum" }];
  const signIns = eq(authEvents.type, "federated_sign_in");
  const page = browser(context, member.email);
  await page.signIn(site);
  // Sign-in times have whole-second precision and event IDs are random. Make the older ID sort last.
  await db.update(authEvents).set({ id: "z" }).where(signIns);
  await federation.notifyAccessLost(lost);
  assert.deepEqual(logout.audiences(), [site.client_id]);
  await page.signIn(site);
  await db.update(authEvents).set({ occurredAt: new Date(0) }).where(signIns);
  await federation.notifyAccessLost(lost);
  assert.deepEqual(logout.audiences(), [site.client_id]);
});

test("removing a grant or membership through the access service notifies the client", async (t) => {
  const logout = receiver();
  const context = await accessFixture(t, logout.send);
  const { db, federation, ownerId, memberId, site } = context;
  const access = createAccess(db, { onAccessLost: federation.notifyAccessLost });
  await addMemberGroup(db, "workshop", [memberId]);
  await grant(db, "forum", { memberGroupId: "workshop" });
  const direct = await access.createGrant(ownerId, { resourceId: "forum", userId: memberId });
  const page = browser(context, member.email);
  await page.signIn(site);
  await access.removeMember(ownerId, "workshop", memberId);
  assert.deepEqual(logout.audiences(), [], "the direct grant still applies");
  await access.removeGrant(ownerId, direct.value!.id);
  assert.deepEqual(logout.audiences(), [site.client_id]);
});

test("only live sessions of the member who lost access are notified", async (t) => {
  const logout = receiver();
  const context = await accessFixture(t, logout.send);
  const { db, federation, memberId, ownerId, site } = context;
  await browser(context, owner.email).signIn(site);
  await browser(context, member.email).signIn(site);
  await db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.userId, memberId));
  await federation.notifyAccessLost([{ userId: memberId, resourceId: "forum" }, { userId: ownerId, resourceId: "git" }]);
  await federation.notifyAccessLost([]);
  assert.deepEqual(logout.audiences(), []);
});

test("deleting an account notifies the linked clients it was signed in to", async (t) => {
  const logout = receiver();
  const context = await accessFixture(t, logout.send);
  const { db, identity, ownerId, memberId, site, lab } = context;
  await grant(db, "forum", { userId: memberId });
  const page = browser(context, member.email);
  await page.signIn(site);
  await page.signIn(lab);
  await identity.remove(ownerId, memberId);
  assert.equal(logout.received[0]?.sub, memberId);
  assert.deepEqual(logout.audiences(), [site.client_id], "lab's resource was never granted");
  const sent = (await db.select().from(authEvents)).filter((event) => event.type === "client_sign_out");
  assert.deepEqual(sent.map((event) => [event.accountId, event.outcome, event.details?.reason]), [[memberId, "success", "access_change"]]);
});

test("only current Porto administrators can register a confidential client", async (t) => {
  const { db, federation, identity, ownerId, input } = await fixture(t);
  const admin = await identity.create(ownerId, { ...owner, email: "admin@example.test", group: "community_admin" });
  const { accessToken } = await adminLogin(db, config, identity, admin.email, owner.password);
  const register = clientRegistrationApi(identity, federation);
  const request = (token?: string, dbInput = input) => new Request(`${config.baseURL}/api/admin/oidc/clients`, {
    method: "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
    body: JSON.stringify(dbInput),
  });
  assert.equal((await register(request())).status, 401);
  assert.equal((await register(request(accessToken, { ...input, backchannelLogoutUri: "https://not-approved.example.test/logout" }))).status, 400);
  const registered = await register(request(accessToken));
  assert.equal(registered.status, 201);
  assert.equal(registered.headers.get("cache-control"), "no-store");
  const client = await registered.json();
  assert.ok(client.client_id && client.client_secret);
  await identity.edit(ownerId, admin.id, { group: "member" });
  assert.equal((await register(request(accessToken))).status, 403);
});

test("all groups reuse SSO, tokens validate, and sign-out is delivered and audited per client", async (t) => {
  const deliveries: string[] = [];
  let failDelivery = false;
  const { db, federation, identity, ownerId, input } = await fixture(t, async (_url, init) => {
    const token = (init?.body as URLSearchParams).get("logout_token");
    assert.ok(token);
    assert.equal(init?.redirect, "error");
    deliveries.push(token);
    return new Response(null, { status: failDelivery ? 503 : 204 });
  });
  const discovery = await federation.discovery(new Request(`${config.baseURL}/.well-known/openid-configuration`));
  const metadata = await discovery.json();
  assert.equal(metadata.issuer, config.baseURL);
  assert.equal(metadata.jwks_uri, `${config.baseURL}/oauth/jwks`);
  const first = await federation.register(ownerId, { ...input, postLogoutRedirectUris: ["https://forum.example.test/signed-out"] });
  const second = await federation.register(ownerId, { ...input, name: "Course" });
  const accounts = [
    { ...owner, id: ownerId },
    await identity.create(ownerId, { ...owner, email: "member@example.test", group: "member" }),
    await identity.create(ownerId, { ...owner, email: "admin@example.test", group: "community_admin" }),
  ];
  const verifier = "v".repeat(43);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  function authorize(clientId: string, cookie?: string, redirect = input.redirectUris[0]) {
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirect, response_type: "code", scope: "openid", state: "test-state",
      nonce: "test-nonce", code_challenge: challenge, code_challenge_method: "S256",
    }).toString();
    return federation.handle(new Request(url, { headers: { accept: "text/html", ...(cookie ? { cookie } : {}) } }));
  }
  const invalidRedirect = await authorize(first.client_id, undefined, "https://other.example.test/callback");
  assert.ok(!invalidRedirect.headers.get("location")?.startsWith("https://other.example.test"));
  const jwks = await federation.handle(new Request(metadata.jwks_uri));
  const keys = createLocalJWKSet(await jwks.json());

  for (const actor of accounts) {
    const begun = await authorize(first.client_id);
    const location = new URL(begun.headers.get("location") ?? "", config.baseURL);
    assert.equal(location.pathname, "/sso/sign-in");
    const signIn = (password: string) => federation.signIn(new Request(location, { method: "POST", headers: { origin: config.baseURL } }),
      { email: actor.email, password, oauth_query: location.search.slice(1) });
    if (actor.id === ownerId) assert.equal((await signIn("incorrect-password"))?.status, 401);
    const login = await withSecondFactor(db, config, federation, actor.email, (await signIn(owner.password))!);
    assert.equal(login.status, 302);
    const cookie = login.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    assert.ok(cookie);
    const resumed = await authorize(second.client_id, cookie);
    let sid: unknown;
    let idToken = "";
    for (const [client, response] of [[first, login], [second, resumed]] as const) {
      const returnUrl = new URL(response.headers.get("location") ?? "", config.baseURL);
      assert.equal(returnUrl.origin + returnUrl.pathname, input.redirectUris[0]);
      assert.equal(returnUrl.searchParams.get("state"), "test-state");
      const code = returnUrl.searchParams.get("code");
      assert.ok(code);
      const exchange = () => federation.handle(new Request(metadata.token_endpoint, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}` },
        body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: input.redirectUris[0] }),
      }));
      const responses = await Promise.all([exchange(), exchange()]);
      assert.deepEqual(responses.map((item) => item.status).sort(), [200, 400]);
      const tokens = await responses.find((item) => item.ok)!.json();
      if (client === first) idToken = tokens.id_token;
      const { payload } = await jwtVerify(tokens.id_token, keys, { issuer: config.baseURL, audience: client.client_id });
      assert.equal(payload.sub, actor.id);
      assert.equal(payload.nonce, "test-nonce");
      sid = payload.sid;
      assert.equal(typeof sid, "string");
      assert.equal(payload.group, undefined);
      const profile = await federation.handle(new Request(metadata.userinfo_endpoint, { headers: { authorization: `Bearer ${tokens.access_token}` } }));
      assert.deepEqual(await profile.json(), { sub: actor.id });
    }
    failDelivery = actor.id === ownerId;
    if (actor.id === ownerId) {
      const url = new URL(metadata.end_session_endpoint);
      url.search = new URLSearchParams({ id_token_hint: idToken, post_logout_redirect_uri: "https://forum.example.test/signed-out", state: "logout-state" }).toString();
      const logout = await federation.handle(new Request(url, { headers: { cookie, accept: "text/html" } }));
      assert.equal(logout.status, 302);
      assert.equal(logout.headers.get("location"), "https://forum.example.test/signed-out?state=logout-state");
    } else {
      const logout = await federation.handle(new Request(`${config.baseURL}/oauth/sign-out`, {
        method: "POST", headers: { cookie, origin: config.baseURL },
      }));
      assert.equal(logout.status, 200);
    }
    assert.equal(new URL((await authorize(first.client_id, cookie)).headers.get("location")!, config.baseURL).pathname, "/sso/sign-in");
    const audit = (await db.select().from(authEvents)).filter((event) => event.sessionId === sid);
    assert.deepEqual(audit.map((event) => `${event.type}:${event.outcome}`).sort(), [
      ...Array<string>(2).fill(`client_sign_out:${failDelivery ? "failure" : "success"}`),
      ...Array<string>(2).fill("federated_sign_in:success"), "porto_sign_in:success", "porto_sign_out:success",
    ]);
    const notified = await Promise.all(deliveries.splice(0).map(async (token) => {
      const { payload } = await jwtVerify(token, keys, { issuer: config.baseURL, audience: [first.client_id, second.client_id] });
      assert.equal(payload.sub, actor.id);
      assert.equal(payload.sid, sid);
      assert.ok(payload.jti);
      assert.equal(payload.nonce, undefined);
      assert.deepEqual(payload.events, { "http://schemas.openid.net/event/backchannel-logout": {} });
      return payload.aud;
    }));
    assert.deepEqual(notified.sort(), [first.client_id, second.client_id].sort());
  }
  await adminLogin(db, config, identity, owner.email, owner.password);
  const events = await db.select().from(authEvents);
  assert.ok(events.some((event) => event.type === "admin_sign_in" && event.outcome === "success" && event.accountId === ownerId));
  assert.ok(events.some((event) => event.type === "porto_sign_in" && event.outcome === "failure" && event.accountId === ownerId));
});

test("the runtime exposes the access API", async (t) => {
  const context = await fixture(t);
  const variables = {
    PORTO_DATABASE_URL: context.url,
    PORTO_BETTER_AUTH_URL: config.baseURL,
    PORTO_BETTER_AUTH_SECRET: "a".repeat(64),
    PORTO_ADMIN_JWT_TTL_SECONDS: "900",
    PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS: config.logoutUrls[0],
  };
  for (const [name, value] of Object.entries(variables)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const totp = await currentCode(context.db, { secret: "a".repeat(64) }, owner.email);
  const runtime = await getRuntime();
  const login = await runtime.admin.login(new Request(`${config.baseURL}/api/admin/auth/login`, {
    method: "POST", body: JSON.stringify({ email: owner.email, password: owner.password, totp }),
  }));
  const { accessToken } = await login.json();
  const response = await runtime.access.listResources(new Request(`${config.baseURL}/api/admin/resources`, {
    headers: { authorization: `Bearer ${accessToken}` },
  }));
  assert.deepEqual(await response.json(), { resources: [] });
});
