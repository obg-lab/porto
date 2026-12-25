// Spec 009 over HTTP: every response of the administrative sign-in, the token rule, and the reset.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { promisify } from "node:util";
import { base32Decode, totp } from "../../src/mfa/totp";
import { enableMfa } from "./mfa-support";
import {
  api, browser, createUser, expectStatus, missingId, ownerId, ownerToken, registerClient, setting, signInTo, unique, userInfo,
  type User,
} from "./support";

const loginPath = "/api/admin/auth/login";
const attempt = (user: User, proof: { totp?: string; recoveryCode?: string } = {}) =>
  api("POST", loginPath, { body: { email: user.email, password: user.password, ...proof } });
const code = (secret: string, offset = 0) => totp(base32Decode(secret), Date.now() + offset * 30_000);
async function wrongCode(secret: string) {
  const accepted = await Promise.all([-1, 0, 1, 2].map((offset) => code(secret, offset)));
  return ["000000", "111111", "222222", "333333", "444444"].find((value) => !accepted.includes(value))!;
}
const readUser = async (id: string, token: string) => api("GET", `/api/admin/users/${id}`, { token });
const reset = (id: string, token?: string) => api("DELETE", `/api/admin/users/${id}/mfa`, { token });

/** An administrator or member with a second factor and, for administrators, a token. */
async function enrolled(group: "owner" | "community_admin" | "member") {
  const user = await createUser(group);
  const mfa = await enableMfa(user.id);
  const token = group === "member" ? ""
    : expectStatus(await attempt(user, { recoveryCode: mfa.recoveryCodes[9] }), 200).accessToken as string;
  return { ...user, ...mfa, token };
}

test("the sign-in answers each situation as the spec's table says", async () => {
  const unenrolled = await createUser("community_admin");
  expectStatus(await attempt(unenrolled), 403, "mfa_setup_required");
  expectStatus(await attempt(unenrolled, { totp: "123456" }), 403, "mfa_setup_required");
  expectStatus(await attempt({ ...unenrolled, password: "not-the-password" }), 401, "invalid_credentials");

  const admin = await enrolled("community_admin");
  expectStatus(await attempt({ ...admin, password: "not-the-password" }, { totp: await code(admin.secret) }),
    401, "invalid_credentials");
  const missing = await attempt(admin);
  expectStatus(missing, 401, "mfa_required");
  assert.equal(missing.body.accessToken, undefined);
  expectStatus(await attempt(admin, { totp: await wrongCode(admin.secret) }), 401, "invalid_mfa_code");
  expectStatus(await attempt(admin, { totp: await code(admin.secret, -3) }), 401, "invalid_mfa_code");
  expectStatus(await attempt(admin, { recoveryCode: "aaaaa-aaaaa" }), 401, "invalid_mfa_code");
  expectStatus(await attempt(admin, { totp: "123456", recoveryCode: admin.recoveryCodes[0] }), 400, "invalid_input");
  expectStatus(await api("POST", loginPath, { body: { email: admin.email, password: admin.password, totp: 123456 } }),
    400, "invalid_input");

  const used = await code(admin.secret);
  const signedIn = expectStatus(await attempt(admin, { totp: used }), 200);
  assert.deepEqual([signedIn.tokenType, signedIn.expiresIn], ["Bearer", 900]);
  expectStatus(await readUser(admin.id, signedIn.accessToken), 200);
  expectStatus(await attempt(admin, { totp: used }), 401, "invalid_mfa_code");
  assert.equal(expectStatus(await readUser(admin.id, await ownerToken()), 200).user.mfaEnabled, true);
  assert.equal(expectStatus(await readUser(unenrolled.id, await ownerToken()), 200).user.mfaEnabled, false);
  const listed = expectStatus(await api("GET", `/api/admin/users?q=${admin.email}`, { token: await ownerToken() }), 200);
  assert.equal(listed.users[0].mfaEnabled, true);

  const member = await enrolled("member");
  expectStatus(await attempt(member, { totp: await code(member.secret) }), 403, "forbidden");
});

test("a TOTP code and a recovery code each work once under simultaneous requests", async () => {
  const admin = await enrolled("community_admin");
  for (const proof of [{ totp: await code(admin.secret) }, { recoveryCode: admin.recoveryCodes[0] }]) {
    const replies = await Promise.all(Array.from({ length: 5 }, () => attempt(admin, proof)));
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 401, 401, 401, 401]);
  }
});

test("ten wrong codes block the account with 429 and Retry-After, and the history records it", async () => {
  const admin = await enrolled("community_admin");
  const wrong = await wrongCode(admin.secret);
  const replies = await Promise.all(Array.from({ length: 14 }, () => attempt(admin, { totp: wrong })));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [...Array(10).fill(401), ...Array(4).fill(429)]);
  const blocked = await attempt(admin, { recoveryCode: admin.recoveryCodes[0] });
  expectStatus(blocked, 429, "mfa_locked");
  const wait = Number(blocked.headers.get("retry-after"));
  assert.ok(wait > 0 && wait <= 900, `Retry-After ${wait}`);
  expectStatus(await attempt(admin), 401, "mfa_required");

  const history = expectStatus(await api("GET", `/api/admin/auth-events?category=mfa&userId=${admin.id}&limit=100`,
    { token: await ownerToken() }), 200);
  const types = (history.events as { type: string; outcome: string }[]).map((event) => `${event.type}:${event.outcome}`);
  assert.equal(types.filter((type) => type === "mfa_failed:failure").length, 10);
  assert.equal(types.filter((type) => type === "mfa_locked:failure").length, 1);
  assert.ok(types.includes("mfa_enabled:success") && types.includes("mfa_recovery_code_used:success"));
  for (const hidden of [wrong, admin.secret, ...admin.recoveryCodes]) {
    assert.ok(!JSON.stringify(history).includes(hidden), "no code or secret in the history");
  }
});

test("the reset follows the role rules and answers 204, 401, 403, and 404", async () => {
  const [admin, peer, otherOwner, member] = await Promise.all(
    [enrolled("community_admin"), enrolled("community_admin"), enrolled("owner"), enrolled("member")]);
  const owner = await ownerToken();
  expectStatus(await reset(member.id), 401, "unauthorized");
  expectStatus(await reset(peer.id, admin.token), 403, "forbidden");
  expectStatus(await reset(admin.id, admin.token), 403, "self_mfa_reset");
  expectStatus(await reset(await ownerId(), owner), 403, "self_mfa_reset");
  expectStatus(await reset(otherOwner.id, admin.token), 404, "user_not_found");
  expectStatus(await reset(missingId, owner), 404, "user_not_found");
  assert.equal(expectStatus(await readUser(peer.id, owner), 200).user.mfaEnabled, true, "refused resets change nothing");

  expectStatus(await reset(member.id, admin.token), 204);
  expectStatus(await reset(peer.id, owner), 204);
  expectStatus(await reset(otherOwner.id, owner), 204);
  expectStatus(await reset(member.id, owner), 204);
  assert.equal(expectStatus(await readUser(member.id, owner), 200).user.mfaEnabled, false);

  expectStatus(await readUser(peer.id, peer.token), 401, "unauthorized");
  expectStatus(await attempt(peer, { totp: await code(peer.secret) }), 403, "mfa_setup_required");
  // Turned on again, the earlier token stays rejected.
  await enableMfa(peer.id);
  expectStatus(await readUser(peer.id, peer.token), 401, "unauthorized");

  const demoted = await enrolled("community_admin");
  expectStatus(await api("PATCH", `/api/admin/users/${demoted.id}`, { token: owner, body: { group: "member" } }), 200);
  expectStatus(await reset(member.id, demoted.token), 403, "forbidden");

  const history = expectStatus(await api("GET", `/api/admin/auth-events?type=mfa_reset&userId=${peer.id}`, { token: owner }), 200);
  assert.equal(history.events.length, 1);
  assert.equal(history.events[0].account.id, peer.id);
  assert.ok(history.events[0].actor.id);
});

test("a reset ends the account's browser sessions", async () => {
  const account = await createUser("member", `Member ${unique()}`);
  const client = await registerClient();
  const session = browser(account);
  const first = await signInTo(session, client, "openid");
  assert.equal(first.prompted, true);
  await userInfo(first.accessToken);
  await enableMfa(account.id);
  assert.equal((await signInTo(session, client, "openid")).prompted, false, "an existing session is kept");
  expectStatus(await reset(account.id, await ownerToken()), 204);
  assert.equal((await signInTo(session, client, "openid")).prompted, true);
});

test("a password sign-in started by an application asks an enrolled account for the second factor", async () => {
  const account = await createUser("member");
  await enableMfa(account.id);
  const client = await registerClient();
  // The browser helper answers the second step, and fails if no pending sign-in was created.
  const signedIn = await signInTo(browser(account), client, "openid");
  assert.equal(signedIn.claims.sub, account.id);
});

test("the operator command removes an owner's second factor and no one else's", async () => {
  const [lost, admin] = await Promise.all([enrolled("owner"), enrolled("community_admin")]);
  const environment = {
    ...process.env, PORTO_DATABASE_URL: setting("PORTO_TEST_DATABASE_URL"), PORTO_DATABASE_AUTH_TOKEN: "",
    PORTO_BETTER_AUTH_URL: setting("PORTO_TEST_ORIGIN"), PORTO_BETTER_AUTH_SECRET: setting("PORTO_TEST_AUTH_SECRET"),
    PORTO_ADMIN_JWT_TTL_SECONDS: "900", PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS: "",
  };
  const run = (email: string) => promisify(execFile)("pnpm", ["--silent", "owner:reset-mfa", "--email", email], { env: environment });
  await assert.rejects(run(admin.email), (error: { code?: number; stdout?: string }) =>
    error.code === 1 && /No owner account/.test(error.stdout!));
  expectStatus(await readUser(admin.id, admin.token), 200);
  assert.match((await run(lost.email)).stdout, /Second factor removed/);
  expectStatus(await readUser(lost.id, lost.token), 401, "unauthorized");
  expectStatus(await attempt(lost, { totp: await code(lost.secret) }), 403, "mfa_setup_required");
});
