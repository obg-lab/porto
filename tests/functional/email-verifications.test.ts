// Spec 005 email verification over HTTP, and acceptance criteria 4 to 6 as far as they can be reached
// without the screens.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { assertNoLinks, latestToken, messagesTo, recoveryToken, serverLog, withAccounts } from "./accounts-support";
import {
  api, browser, communityAdmin, createUser, entitlementClient, createResource, expectStatus, memberToken,
  missingId, origin, ownerId, ownerToken, redirectUri, unique,
} from "./support";

const path = (id: string) => `/api/admin/users/${id}/email-verifications`;
const verify = async (id: string, token?: string) => api("POST", path(id), { token: token ?? await ownerToken() });

test("an administrator sends a verification, and an email change unverifies the address and tells the previous one", async () => {
  const account = await createUser();
  const sent = await verify(account.id);
  const body = expectStatus(sent, 201);
  assert.deepEqual(Object.keys(body.emailVerification).sort(), ["delivery", "expiresAt"]);
  assert.equal(body.emailVerification.delivery, "sent");
  const stale = await latestToken(account.email, "email_verification");

  expectStatus(await verify(account.id), 201);
  const token = await latestToken(account.email, "email_verification");
  assert.deepEqual(await withAccounts(({ accounts }) => accounts.confirmEmail(stale)), { status: "invalid" });
  assert.deepEqual(await withAccounts(({ accounts }) => accounts.confirmEmail(token)), { status: "ok" });
  expectStatus(await verify(account.id), 409, "email_already_verified");

  const moved = `moved-${unique()}@example.test`;
  const owner = await ownerToken();
  expectStatus(await api("PATCH", `/api/admin/users/${account.id}`, { token: owner, body: { email: moved } }), 200);
  const [notice] = await messagesTo(account.email, "email_changed");
  assert.ok(notice && !notice.text.includes("http"));
  expectStatus(await verify(account.id), 201);

  const history = await api("GET", `/api/admin/auth-events?userId=${account.id}`, { token: owner });
  const types = (expectStatus(history, 200).events as { type: string }[]).map((event) => event.type);
  assert.ok(types.includes("email_verified") && types.includes("email_changed"));
  await assertNoLinks(JSON.stringify(sent.body), JSON.stringify(history.body), await serverLog());
});

test("sending a verification follows the administrative permissions", async () => {
  const admin = await communityAdmin();
  const member = await createUser();
  expectStatus(await api("POST", path(member.id)), 401, "unauthorized");
  expectStatus(await verify(member.id, await memberToken()), 403, "forbidden");
  expectStatus(await verify(member.id, admin.token), 201);
  expectStatus(await verify(await ownerId(), admin.token), 404, "user_not_found");
  expectStatus(await verify(missingId), 404, "user_not_found");
});

test("after a reset from an application, old sessions, tokens and password fail and the person returns", async () => {
  const account = await communityAdmin();
  expectStatus(await verify(account.id), 201);
  const verification = await latestToken(account.email, "email_verification");
  await withAccounts(({ accounts }) => accounts.confirmEmail(verification));
  const resource = await createResource();
  const client = await entitlementClient([resource.id]);
  const session = browser(account);
  assert.equal((await session.authorize(client)).prompted, true);

  // The signed request that the sign-in page shows to a visitor.
  const visitor = browser(account);
  const start = await visitor.send(`/oauth/authorize?${new URLSearchParams({
    client_id: client.id, redirect_uri: redirectUri, response_type: "code", scope: "openid", state: "kept",
    nonce: "nonce", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", code_challenge_method: "S256",
  })}`);
  const oauthQuery = new URL(start.headers.get("location")!, origin).search.slice(1);
  const token = await recoveryToken({ email: account.email, oauthQuery });
  const password = randomBytes(18).toString("base64url");
  const reset = await withAccounts(({ accounts }) => accounts.resetPassword(token, password));
  assert.equal(reset.status, "ok");

  expectStatus(await api("GET", "/api/admin/users", { token: account.token }), 401, "unauthorized");
  expectStatus(await api("POST", "/api/admin/auth/login",
    { body: { email: account.email, password: account.password } }), 401, "invalid_credentials");
  // The session ended: the application's next request asks to sign in, where the old password fails.
  await assert.rejects(session.authorize(client), /did not return to the client/);

  assert.ok(reset.status === "ok" && reset.redirectTo);
  const back = new URL(reset.redirectTo, origin);
  assert.equal(back.pathname, "/oauth/authorize");
  assert.deepEqual([back.searchParams.get("client_id"), back.searchParams.get("state")], [client.id, "kept"]);
  // The helper checks the state it sends, so it chooses that one; every other parameter is the recovered one.
  back.searchParams.delete("state");
  const person = browser({ ...account, password });
  const resumed = await person.authorize(client, Object.fromEntries(back.searchParams));
  assert.equal(resumed.prompted, true);
  assert.ok(resumed.code, "back at the application with a code");
  await assertNoLinks(await serverLog());
});
