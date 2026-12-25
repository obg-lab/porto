// Spec 005 verification, recovery and password change against real libSQL, with two instances.
import assert from "node:assert/strict";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import { decodeJwt, SignJWT } from "jose";
import { accountAttempt, authEvents, mfaFactor, user } from "../src/identity/schema";
import { session } from "../src/identity/federation-schema";
import { config, emails, failure, type Fixture, fixture, newPassword, password } from "./accounts-support";
import { adminLogin } from "./mfa-support";

const invalid = { status: "invalid" };
const ok = { status: "ok" };
const typesOf = async (porto: Fixture, userId: string | null) => (await porto.events())
  .filter((event) => event.accountId === userId && /^(email|password)_/.test(event.type))
  .map((event) => `${event.type}:${event.outcome}`);

async function reset(porto: Fixture, address: string = emails.member) {
  await porto.accounts.requestPasswordRecovery({ email: address });
  return porto.token("password_recovery", address);
}

test("a verification link marks the exact address once, sent by an administrator or the person", async (t) => {
  const porto = await fixture(t);
  const { owner, unverified } = porto.ids;
  const sent = await porto.accounts.sendVerification(owner, unverified);
  assert.equal(sent.delivery, "sent");
  assert.ok(Math.abs(Date.parse(sent.expiresAt) - Date.now() - 86_400_000) < 60_000);
  const first = await porto.token("email_verification", emails.unverified);

  const headers = await porto.signIn(emails.unverified);
  assert.deepEqual(await porto.accounts.profile(headers),
    { status: "ok", name: "unverified", email: emails.unverified, emailVerified: false });
  assert.deepEqual(await porto.accounts.sendOwnVerification(headers), { status: "sent" });
  const second = await porto.token("email_verification", emails.unverified);
  assert.deepEqual(await porto.accounts.confirmEmail(first), invalid, "replaced");

  assert.deepEqual(await porto.accounts.openVerification(second), { status: "ok", email: emails.unverified });
  assert.deepEqual(await porto.accounts.emailStatus(owner, unverified), { emailVerified: false }, "opening changes nothing");
  assert.deepEqual(await porto.two.accounts.confirmEmail(second), ok);
  assert.deepEqual(await porto.accounts.confirmEmail(second), invalid);
  assert.deepEqual(await porto.accounts.emailStatus(owner, unverified), { emailVerified: true });
  assert.deepEqual(await typesOf(porto, unverified), ["email_verified:success"]);
  assert.deepEqual(await porto.accounts.sendOwnVerification(headers), { status: "already_verified" });
  assert.equal((await failure(porto.accounts.sendVerification(owner, unverified))).code, "email_already_verified");
  assert.deepEqual(await porto.accounts.profile(new Headers()), { status: "signed_out" });
});

test("verification follows the role rules and the person's own sends are limited", async (t) => {
  const porto = await fixture(t);
  const { owner, admin, member, unverified } = porto.ids;
  assert.equal((await failure(porto.accounts.sendVerification(admin, owner))).code, "user_not_found");
  assert.equal((await failure(porto.accounts.sendVerification(admin, "missing"))).code, "user_not_found");
  assert.equal((await failure(porto.accounts.sendVerification(member, unverified))).code, "forbidden");
  assert.equal((await failure(porto.accounts.emailStatus(admin, owner))).code, "user_not_found");
  const headers = await porto.signIn(emails.unverified);
  for (let index = 0; index < 3; index++) await porto.accounts.sendOwnVerification(headers);
  assert.equal((await porto.accounts.sendOwnVerification(headers)).status, "limited");
});

test("changing an email unverifies it, ends its links and notifies a verified previous address", async (t) => {
  const porto = await fixture(t);
  const { owner, member, unverified } = porto.ids;
  const recovery = await reset(porto);
  await porto.accounts.sendVerification(owner, unverified);
  const verification = await porto.token("email_verification", emails.unverified);

  await porto.identity.edit(owner, member, { email: "moved@example.test" });
  await porto.identity.edit(owner, unverified, { email: "elsewhere@example.test" });
  await porto.identity.edit(owner, member, { name: "Same address", email: "moved@example.test" });
  const notices = (await porto.outboxMessages()).filter((message) => message.kind === "email_changed");
  assert.deepEqual(notices.map((message) => message.to), [emails.member], "only a verified address is told");
  assert.ok(!/token=|http/.test(notices[0].text));
  assert.deepEqual(await porto.accounts.emailStatus(owner, member), { emailVerified: false });
  assert.deepEqual(await porto.accounts.openPasswordReset(recovery), invalid);
  assert.deepEqual(await porto.accounts.confirmEmail(verification), invalid);
  // Back to the old address: the old links stay dead.
  await porto.identity.edit(owner, unverified, { email: emails.unverified });
  assert.deepEqual(await porto.accounts.confirmEmail(verification), invalid);

  const changed = (await porto.events()).filter((event) => event.type === "email_changed");
  assert.deepEqual(changed.map((event) => [event.accountId, event.actorId, event.source]),
    [member, unverified, unverified].map((accountId) => [accountId, owner, "admin_api"]));
  assert.ok(!JSON.stringify(changed).includes("@"));
});

test("a link stops working if the address changes without its links being dropped", async (t) => {
  const porto = await fixture(t);
  await porto.accounts.sendVerification(porto.ids.owner, porto.ids.unverified);
  const verification = await porto.token("email_verification", emails.unverified);
  const recovery = await reset(porto);
  await porto.db.update(user).set({ email: "raced@example.test" }).where(eq(user.id, porto.ids.unverified));
  await porto.db.update(user).set({ email: "raced-too@example.test" }).where(eq(user.id, porto.ids.member));
  assert.deepEqual(await porto.accounts.confirmEmail(verification), invalid);
  assert.deepEqual(await porto.accounts.resetPassword(recovery, newPassword), invalid);
});

test("recovery answers the same, in the same minimum time, and links only verified accounts 3 times an hour", async (t) => {
  const porto = await fixture(t, { minimumMs: 300 });
  const timed = async (email: string, on = porto.one) => {
    const started = performance.now();
    assert.deepEqual(await on.accounts.requestPasswordRecovery({ email }), ok);
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 295 && elapsed < 900, `${email}: ${elapsed} ms`);
  };
  await timed("nobody@example.test");
  await timed(emails.unverified);
  await Promise.all([timed(emails.member), timed(` ${emails.member.toUpperCase()} `, porto.two),
    timed(emails.member), timed(emails.member, porto.two), timed(emails.member)]);
  const messages = await porto.outboxMessages();
  assert.deepEqual(messages.map((message) => message.to), Array(3).fill(emails.member));
  assert.deepEqual((await typesOf(porto, porto.ids.member)).sort(),
    [...Array(2).fill("password_reset_requested:failure"), ...Array(3).fill("password_reset_requested:success")]);
  assert.deepEqual(await typesOf(porto, porto.ids.unverified), ["password_reset_requested:failure"]);
  assert.deepEqual(await typesOf(porto, null), ["password_reset_requested:failure"]);
  assert.ok(!JSON.stringify(await porto.events()).includes("nobody"));
  assert.deepEqual(await porto.accounts.requestPasswordRecovery({ email: "not an address" }), { status: "invalid_input" });
});

test("a provider that never answers neither delays recovery nor shows an account", async (t) => {
  let abandoned = 0;
  const porto = await fixture(t, {
    minimumMs: 400,
    email: {
      env: {
        NODE_ENV: "test", PORTO_EMAIL_PROVIDER: "resend", PORTO_EMAIL_API_KEY: "test-key",
        PORTO_EMAIL_FROM: "porto@example.test", PORTO_BETTER_AUTH_URL: config.baseURL,
      },
      fetch: ((_url: unknown, init?: RequestInit) => new Promise((_, fail) => {
        init!.signal!.addEventListener("abort", () => { abandoned++; fail(init!.signal!.reason); });
      })) as typeof fetch,
      timeoutMs: 60_000,
    },
  });
  for (const email of [emails.member, "nobody@example.test"]) {
    const started = performance.now();
    assert.deepEqual(await porto.accounts.requestPasswordRecovery({ email }), ok);
    assert.ok(performance.now() - started < 1000);
  }
  // The send is over by the time of the answer: nothing has to run after the response.
  assert.equal(abandoned, 1);
});

test("a reset ends sessions, notifies clients, rejects older tokens, keeps the second factor and tells the person", async (t) => {
  const porto = await fixture(t);
  const { member, admin } = porto.ids;
  await porto.factors.enroll(member);
  const before = await porto.signIn(emails.member);
  const [{ id: sessionId }] = await porto.db.select({ id: session.id }).from(session).where(eq(session.userId, member));
  await porto.db.insert(authEvents).values({
    id: "federated", occurredAt: new Date(), type: "federated_sign_in", source: "sso", outcome: "success",
    accountId: member, sessionId, clientId: await client(porto),
  });
  const factor = await porto.db.select().from(mfaFactor).where(eq(mfaFactor.userId, member)).get();
  const token = await reset(porto);
  assert.deepEqual(await porto.accounts.openPasswordReset(token), { status: "ok", email: emails.member });
  assert.deepEqual(await porto.accounts.resetPassword(token, "short"), { status: "invalid_input", fields: ["password"] });
  const results = await Promise.all([porto.one, porto.two].map((on) => on.accounts.resetPassword(token, newPassword)));
  assert.deepEqual(results.map((result) => result.status).sort(), ["invalid", "ok"]);
  assert.deepEqual(results.find((result) => result.status === "ok"), { status: "ok", redirectTo: null });

  assert.equal(await porto.browser.current(before), undefined);
  assert.deepEqual(porto.notices, [{ sub: member, sid: sessionId }]);
  const [delivery] = await porto.db.select().from(authEvents).where(eq(authEvents.type, "client_sign_out"));
  assert.deepEqual(delivery.details, { reason: "password_reset" });
  await assert.rejects(porto.signIn(emails.member, password));
  await porto.signIn(emails.member, newPassword);
  assert.deepEqual(await porto.db.select().from(mfaFactor).where(eq(mfaFactor.userId, member)).get(),
    { ...factor!, lastUsedStep: (await porto.db.select().from(mfaFactor).where(eq(mfaFactor.userId, member)).get())!.lastUsedStep });
  const notices = (await porto.outboxMessages()).filter((message) => message.kind === "password_changed");
  assert.deepEqual(notices.map((message) => message.to), [emails.member]);
  assert.ok(!/token=|http/.test(notices[0].text));
  assert.deepEqual((await typesOf(porto, member)).slice(-1), ["password_reset:success"]);
  assert.ok(!JSON.stringify(await porto.events()).includes(token));

  // Administrative tokens.
  const old = await adminLogin(porto.db, config, porto.identity, emails.admin, password);
  assert.equal(await porto.identity.authenticate(`Bearer ${old.accessToken}`), admin);
  await porto.accounts.requestPasswordRecovery({ email: emails.admin });
  await porto.accounts.resetPassword(await porto.token("password_recovery", emails.admin), newPassword);
  const fresh = await adminLogin(porto.db, config, porto.identity, emails.admin, newPassword);
  assert.equal((await failure(porto.two.identity.authenticate(`Bearer ${old.accessToken}`))).status, 401);
  assert.equal(await porto.two.identity.authenticate(`Bearer ${fresh.accessToken}`), admin);
});

test("a token is compared with the time of the change to the millisecond", async (t) => {
  const porto = await fixture(t);
  const { admin } = porto.ids;
  const { accessToken } = await adminLogin(porto.db, config, porto.identity, emails.admin, password);
  const issuedAt = Math.round(decodeJwt(accessToken).iat! * 1000);
  const changed = (at: number) => porto.db.update(user).set({ passwordChangedAt: new Date(at) }).where(eq(user.id, admin));
  await changed(issuedAt - 1);
  assert.equal(await porto.identity.authenticate(`Bearer ${accessToken}`), admin, "issued just after");
  await changed(issuedAt + 1);
  assert.equal((await failure(porto.identity.authenticate(`Bearer ${accessToken}`))).code, "unauthorized", "just before");
  // A token with a whole-second time, issued in the same second, cannot be told apart and is rejected.
  const second = Math.floor(Date.now() / 1000);
  await changed(second * 1000 + 1);
  const coarse = await new SignJWT({ mfa: (await porto.factors.enabled(porto.db, admin))!.id })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" }).setSubject(admin).setIssuer(config.baseURL)
    .setAudience("porto-admin").setIssuedAt(second).setExpirationTime(second + 60)
    .sign(new TextEncoder().encode(config.secret));
  assert.equal((await failure(porto.identity.authenticate(`Bearer ${coarse}`))).code, "unauthorized");
});

async function client(porto: Fixture) {
  const registered = await porto.federation.register(porto.ids.owner, {
    name: "Forum", redirectUris: ["https://forum.example.test/callback"], allowedScopes: ["openid"],
    backchannelLogoutUri: config.logoutUrls[0], postLogoutRedirectUris: [],
  });
  return registered.client_id;
}

/** The signed request that the sign-in page receives from an application. */
async function authorizationQuery(porto: Fixture) {
  const clientId = await client(porto);
  const query = new URLSearchParams({
    client_id: clientId, redirect_uri: "https://forum.example.test/callback", response_type: "code", scope: "openid",
    state: "state-1", nonce: "nonce-1", code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
  });
  const response = await porto.federation.handle(new Request(`${config.baseURL}/oauth/authorize?${query}`,
    { headers: { accept: "text/html", "sec-fetch-mode": "navigate" } }));
  return { sent: query, signed: new URL(response.headers.get("location")!, config.baseURL).search.slice(1) };
}

test("recovery keeps an application's validated request, or a direct destination, and nothing else", async (t) => {
  const porto = await fixture(t);
  const { sent, signed } = await authorizationQuery(porto);
  const destination = async (request: { oauthQuery?: string; returnTo?: string }) => {
    await porto.db.delete(accountAttempt);
    await porto.accounts.requestPasswordRecovery({ email: emails.member, ...request });
    const result = await porto.accounts.resetPassword(
      await porto.token("password_recovery", emails.member), newPassword);
    assert.equal(result.status, "ok");
    return result.status === "ok" ? result.redirectTo : undefined;
  };
  const back = new URL((await destination({ oauthQuery: signed }))!, config.baseURL);
  assert.equal(back.pathname, "/oauth/authorize");
  assert.deepEqual(Object.fromEntries(back.searchParams), Object.fromEntries(sent));
  assert.ok(!(await porto.outboxMessages()).some((message) => message.text.includes("state-1")));
  assert.equal(await destination({ oauthQuery: signed.replace("state-1", "state-2") }), null, "tampered");
  assert.equal(await destination({ oauthQuery: sent.toString() }), null, "unsigned");
  assert.equal(await destination({ returnTo: "/account" }), "/sso/sign-in?return_to=%2Faccount");
  assert.equal(await destination({ returnTo: "https://evil.example.test/" }), null);
});

test("a password change needs the current password, keeps this session and ends the others", async (t) => {
  const porto = await fixture(t);
  const { admin } = porto.ids;
  const here = await porto.signIn(emails.admin);
  const there = await porto.signIn(emails.admin, password, porto.two);
  const token = await adminLogin(porto.db, config, porto.identity, emails.admin, password);
  await porto.accounts.requestPasswordRecovery({ email: emails.admin });
  const recovery = await porto.token("password_recovery", emails.admin);
  const change = (currentPassword: string, next: string, headers = here) =>
    porto.accounts.changePassword(headers, { currentPassword, newPassword: next });

  assert.deepEqual(await change(password, "short"), { status: "invalid_input", fields: ["newPassword"] });
  assert.deepEqual(await change("wrong-password", newPassword), { status: "invalid_password" });
  assert.deepEqual(await change(password, newPassword, new Headers()), { status: "signed_out" });
  await porto.db.update(session).set({ createdAt: new Date(Date.now() - 12 * 3_600_000) });
  assert.deepEqual(await change(password, newPassword), { status: "expired" });
  await porto.db.update(session).set({ createdAt: new Date() });
  assert.deepEqual(await change(password, newPassword), ok);

  assert.ok(await porto.browser.current(here));
  assert.equal(await porto.browser.current(there), undefined);
  assert.equal((await failure(porto.identity.authenticate(`Bearer ${token.accessToken}`))).status, 401);
  assert.deepEqual(await porto.accounts.openPasswordReset(recovery), invalid);
  await porto.signIn(emails.admin, newPassword);
  assert.deepEqual((await porto.outboxMessages()).filter((message) => message.kind === "password_changed")
    .map((message) => message.to), [emails.admin]);
  assert.deepEqual((await typesOf(porto, admin)).slice(-1), ["password_changed:success"]);
});

test("10 wrong current passwords block the change for every account, with or without a second factor", async (t) => {
  const porto = await fixture(t);
  const headers = await porto.signIn(emails.member);
  const change = (currentPassword: string, on = porto.one) =>
    on.accounts.changePassword(headers, { currentPassword, newPassword });
  const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    change("wrong-password", index % 2 ? porto.two : porto.one)));
  assert.equal(results.filter((result) => result.status === "invalid_password").length, 10);
  assert.equal(results.filter((result) => result.status === "locked").length, 2);
  const blocked = await change(password);
  assert.equal(blocked.status, "locked", "the right password learns nothing either");
  assert.equal((await porto.db.select().from(accountAttempt)
    .where(and(eq(accountAttempt.kind, "wrong_password")))).length, 10);
  assert.ok(!(await porto.events()).some((event) => event.type === "mfa_failed"));
});

test("sign-in and password change work when email is not configured", async (t) => {
  const porto = await fixture(t, { email: { env: {} } });
  const headers = await porto.signIn(emails.member);
  assert.deepEqual(await porto.accounts.requestPasswordRecovery({ email: emails.member }), ok);
  assert.deepEqual(await porto.accounts.sendOwnVerification(await porto.signIn(emails.unverified)), { status: "failed" });
  assert.equal((await porto.accounts.sendVerification(porto.ids.owner, porto.ids.unverified)).delivery, "failed");
  await porto.identity.edit(porto.ids.owner, porto.ids.admin, { email: "new-admin@example.test" });
  assert.deepEqual(await porto.accounts.changePassword(headers, { currentPassword: password, newPassword }), ok);
});
