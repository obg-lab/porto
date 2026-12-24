// Spec 006 over HTTP: the six client operations and acceptance criteria 1 to 6.
// Logout notices are read from the history: the harness has one receiver port, which the access removal
// tests own while files run in parallel. Delivery to a receiver is covered by the integration tests.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  api, browser, type Browser, type Client, createGrant, createResource, createUser, entitlementClient, exchange,
  expectStatus, memberToken, missingId, origin, ownerId, ownerToken, redirectUri, registerClient, setting,
  signInTo, unique, userInfo,
} from "./support";

const path = "/api/admin/oidc/clients";
const logoutUrl = "https://app.example.test/logout";

const as = async (method: string, suffix = "", body?: unknown) =>
  api(method, `${path}${suffix}`, { token: await ownerToken(), body });
const read = async (client: Client) => expectStatus(await as("GET", `/${client.id}`), 200).client;
const change = async (client: Client, body: unknown) =>
  expectStatus(await as("PATCH", `/${client.id}`, body), 200).client;

/** The client's events, oldest first, as the history API of Spec 007 returns them. */
async function history(clientId: string) {
  const reply = await api("GET", `/api/admin/auth-events?limit=100&clientId=${clientId}`, { token: await ownerToken() });
  return (expectStatus(reply, 200, undefined, "read history").events as {
    type: string; actor: { id: string } | null; target: { type: string; id: string } | null; details: Record<string, string>;
  }[]).reverse();
}
const notices = async (client: Client) => (await history(client.id)).filter((event) => event.type === "client_sign_out")
  .map((event) => event.details.reason);

/** An authorization request that Porto must refuse in place, without sending the browser anywhere. */
async function refused(session: Browser, client: Client, redirect = redirectUri) {
  const response = await session.send(`/oauth/authorize?${new URLSearchParams({
    client_id: client.id, redirect_uri: redirect, response_type: "code", scope: "openid", state: unique(),
    code_challenge: createHash("sha256").update(randomBytes(32)).digest("base64url"), code_challenge_method: "S256",
  })}`);
  assert.equal(response.status, 400, "authorization is refused");
  assert.equal(response.headers.get("location"), null, "without a redirect");
}

const userInfoStatus = async (accessToken: string) =>
  (await fetch(`${origin}/oauth/userinfo`, { headers: { authorization: `Bearer ${accessToken}` } })).status;

test("an administrator finds a client, changes its return URL, and signs in with the new one", async () => {
  const name = `Find ${unique()}`;
  const client = await registerClient({ name });
  const session = browser(await createUser());
  await signInTo(session, client, "openid");

  const found: { client_id: string; name: string }[] = [];
  let cursor: string | null = null;
  do {
    const page: { clients: typeof found; nextCursor: string | null } =
      expectStatus(await as("GET", `?limit=2${cursor ? `&cursor=${cursor}` : ""}`), 200);
    assert.ok(page.clients.length <= 2);
    found.push(...page.clients);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(found.filter((item) => item.name === name).length, 1);
  assert.equal(new Set(found.map((item) => item.client_id)).size, found.length, "no client is repeated");
  for (const query of ["?limit=101", "?limit=1&limit=1", "?cursor=bad", "?q=x"]) {
    expectStatus(await as("GET", query), 400, "invalid_input", query);
  }

  const before = await read(client);
  assert.deepEqual(Object.keys(before).sort(), [
    "accessResourceIds", "allowedScopes", "backchannelLogoutUri", "client_id", "createdAt", "enabled", "name",
    "postLogoutRedirectUris", "redirectUris", "resources", "updatedAt",
  ]);
  const next = `${redirectUri}/next`;
  assert.deepEqual((await change(client, { redirectUris: [next] })).redirectUris, [next]);
  await refused(session, client);
  const authorization = await session.authorize(client, { redirect_uri: next });
  const tokens = await exchange(client, authorization.code!, authorization.verifier, { redirect_uri: next });
  assert.equal(tokens.status, 200, tokens.body.error);

  for (const invalid of [{}, { redirectUris: [] }, { redirectUris: ["abc"] }, { backchannelLogoutUri: "abc" }, { backchannelLogoutUri: "https://other.example.test/logout" },
    { allowedScopes: ["mcp:tools"] }, { client_id: "other" }]) {
    expectStatus(await as("PATCH", `/${client.id}`, invalid), 400, "invalid_input", JSON.stringify(invalid));
  }
  for (const [method, suffix, body] of [["GET", ""], ["PATCH", "", { name: "x" }], ["DELETE", ""], ["POST", "/secret"]] as const) {
    expectStatus(await as(method, `/${missingId}${suffix}`, body), 404, "client_not_found", method);
  }
});

test("a replaced secret takes over at once and no other response or log contains either secret", async () => {
  const client = await registerClient();
  const session = browser(await createUser());
  const { accessToken } = await signInTo(session, client, "openid");
  const reply = await as("POST", `/${client.id}/secret`);
  const { client_secret: secret } = expectStatus(reply, 201);
  assert.notEqual(secret, client.secret);

  const authorization = await session.authorize(client);
  const old = await exchange(client, authorization.code!, authorization.verifier);
  assert.equal(old.body.error, "invalid_client");
  const fresh = await exchange({ ...client, secret }, authorization.code!, authorization.verifier);
  assert.equal(fresh.status, 200, fresh.body.error);
  assert.equal(await userInfoStatus(accessToken), 200, "earlier tokens continue");

  const exposed = [
    JSON.stringify(await read(client)), JSON.stringify((await as("GET", "?limit=100")).body),
    await readFile(setting("PORTO_TEST_LOG_FILE"), "utf8"),
  ].join("\n");
  assert.ok(exposed.includes("oidc.client_secret_replaced"), "the server log was read");
  for (const value of [client.secret, secret]) assert.ok(!exposed.includes(value), "a secret was exposed");
});

test("disabling blocks authorization, code exchange and UserInfo and notifies; enabling allows sign-in again", async () => {
  const client = await registerClient();
  const session = browser(await createUser());
  const { accessToken } = await signInTo(session, client, "openid");
  const pending = await session.authorize(client);
  assert.equal(await userInfoStatus(accessToken), 200);

  assert.equal((await change(client, { enabled: false })).enabled, false);
  assert.deepEqual(await notices(client), ["client_disabled"]);
  await refused(session, client);
  const rejected = await exchange(client, pending.code!, pending.verifier);
  assert.ok(rejected.status >= 400 && !rejected.body.access_token);
  assert.ok((await userInfoStatus(accessToken)) >= 400);

  assert.equal((await change(client, { enabled: true })).enabled, true);
  assert.ok((await userInfoStatus(accessToken)) >= 400, "an earlier token stays unusable");
  const late = await exchange(client, pending.code!, pending.verifier);
  assert.ok(late.status >= 400 && !late.body.access_token, "an earlier code stays unusable");
  await signInTo(session, client, "openid");
  assert.deepEqual((await history(client.id)).filter((event) => !["federated_sign_in", "client_sign_out"].includes(event.type))
    .map((event) => event.type), ["client_registered", "client_disabled", "client_enabled"]);
});

test("deleting a client makes its credentials unusable and keeps its history", async () => {
  const client = await registerClient();
  const session = browser(await createUser());
  const { accessToken } = await signInTo(session, client, "openid");
  const pending = await session.authorize(client);

  expectStatus(await as("DELETE", `/${client.id}`), 204);
  expectStatus(await as("GET", `/${client.id}`), 404, "client_not_found");
  expectStatus(await as("DELETE", `/${client.id}`), 404, "client_not_found");
  await refused(session, client);
  const rejected = await exchange(client, pending.code!, pending.verifier);
  assert.ok(rejected.status >= 400 && !rejected.body.access_token);
  assert.ok((await userInfoStatus(accessToken)) >= 400);

  const events = await history(client.id);
  for (const type of ["client_registered", "federated_sign_in", "client_sign_out", "client_deleted"]) {
    assert.ok(events.some((event) => event.type === type), type);
  }
  const deleted = events.find((event) => event.type === "client_deleted")!;
  assert.deepEqual([deleted.actor?.id, deleted.target?.type, deleted.target?.id], [await ownerId(), "client", client.id]);
});

test("unlinking a resource removes its key for that client only", async () => {
  const account = await createUser();
  const kept = await createResource();
  const dropped = await createResource();
  for (const { id } of [kept, dropped]) await createGrant(id, { userId: account.id });
  const site = await entitlementClient([kept.id, dropped.id]);
  const lab = await entitlementClient([dropped.id]);
  const session = browser(account);
  const siteSignIn = await signInTo(session, site);
  const labSignIn = await signInTo(session, lab);
  assert.deepEqual(siteSignIn.claims.entitlements, [kept.key, dropped.key].sort());

  assert.deepEqual((await change(site, { accessResourceIds: [kept.id] })).accessResourceIds, [kept.id]);
  assert.deepEqual((await userInfo(siteSignIn.accessToken)).entitlements, [kept.key]);
  assert.deepEqual((await userInfo(labSignIn.accessToken)).entitlements, [dropped.key]);
  assert.deepEqual((await signInTo(session, site)).claims.entitlements, [kept.key]);
  assert.deepEqual(await notices(site), ["access_change"]);
  assert.deepEqual(await notices(lab), []);
  assert.deepEqual((await history(site.id)).find((event) => event.type === "client_updated")?.details,
    { changedFields: "accessResourceIds" });
});

test("a demoted administrator receives 403 on every operation, and a member cannot sign in to the API", async () => {
  const client = await registerClient();
  const before = await read(client);
  const token = await memberToken();
  for (const [method, suffix, body] of [
    ["GET", ""],
    ["POST", "", { name: "x", redirectUris: [redirectUri], allowedScopes: ["openid"], backchannelLogoutUri: logoutUrl }],
    ["GET", `/${client.id}`], ["PATCH", `/${client.id}`, { enabled: false }],
    ["POST", `/${client.id}/secret`], ["DELETE", `/${client.id}`],
  ] as const) {
    expectStatus(await api(method, `${path}${suffix}`, { token, body }), 403, "forbidden", `${method} ${suffix}`);
    expectStatus(await api(method, `${path}${suffix}`, { body }), 401, "unauthorized", `${method} ${suffix}`);
  }
  assert.deepEqual(await read(client), before);
  const member = await createUser("member");
  const login = await api("POST", "/api/admin/auth/login", { body: { email: member.email, password: member.password } });
  expectStatus(login, 403, "forbidden");
});

test("an MCP client keeps its resource and scope", async () => {
  const resource = setting("PORTO_TEST_MCP_RESOURCE_URL");
  const client = await registerClient({ allowedScopes: ["mcp:tools"], resources: [resource] });
  assert.deepEqual((await read(client)).resources, [resource]);
  for (const invalid of [{ allowedScopes: ["openid"] }, { resources: [] }]) {
    expectStatus(await as("PATCH", `/${client.id}`, invalid), 400, "invalid_input", JSON.stringify(invalid));
  }
  assert.equal((await change(client, { enabled: false })).enabled, false);
  expectStatus(await as("DELETE", `/${client.id}`), 204);
});
