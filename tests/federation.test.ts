import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { createLocalJWKSet, jwtVerify } from "jose";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation } from "../src/identity/federation";
import { clientRegistrationApi } from "../src/identity/http";
import { createIdentity } from "../src/identity/service";
import { authEvents } from "../src/identity/schema";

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
  const identity = createIdentity(db, config);
  await identity.seed(() => owner);
  const ownerId = await identity.authenticate(`Bearer ${(await identity.login(owner.email, owner.password)).accessToken}`);
  const federation = createFederation(db, { ...config, mcp: mcpResource ? { resource: mcpResource, accountIds: [ownerId] } : undefined }, send);
  const input = {
    name: "Forum",
    redirectUris: ["https://forum.example.test/callback"],
    allowedScopes: ["openid" as const],
    backchannelLogoutUri: config.logoutUrls[0],
    postLogoutRedirectUris: [],
  };
  return { db, federation, identity, ownerId, input };
}

test("a linked client receives a signed access token for its MCP resource", async (t) => {
  const resource = "http://localhost:3333/mcp";
  const { federation, identity, ownerId, input } = await fixture(t, undefined, resource);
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
});

test("only current Porto administrators can register a confidential client", async (t) => {
  const { federation, identity, ownerId, input } = await fixture(t);
  const admin = await identity.create(ownerId, { ...owner, email: "admin@example.test", group: "community_admin" });
  const { accessToken } = await identity.login(admin.email, owner.password);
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
    const login = await signIn(owner.password);
    assert.ok(login);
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
  const events = await db.select().from(authEvents);
  assert.ok(events.some((event) => event.type === "admin_sign_in" && event.outcome === "success" && event.accountId === ownerId));
  assert.ok(events.some((event) => event.type === "porto_sign_in" && event.outcome === "failure" && event.accountId === ownerId));
});
