import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { decodeJwt } from "jose";
import { historyFilter } from "../src/history/input";
import { createHistory } from "../src/history/service";
import { createBrowserSession } from "../src/identity/browser-session";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation, secondFactorPage } from "../src/identity/federation";
import { session } from "../src/identity/federation-schema";
import { mfaFailure, authEvents, mfaChallenge, mfaFactor, mfaLock, mfaRecoveryCode, mfaSetup, user } from "../src/identity/schema";
import { createIdentity, IdentityError } from "../src/identity/service";
import { createFactors } from "../src/mfa/factors";
import { createMfa } from "../src/mfa/service";
import { base32Decode, totp } from "../src/mfa/totp";

const config = {
  baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900,
  logoutUrls: ["https://forum.example.test/logout"],
};
const password = "test-only-password-123";
const emails = {
  owner: "owner@example.test", second: "second@example.test", admin: "admin@example.test",
  peer: "peer@example.test", member: "member@example.test",
};

// One application instance: its own connection and services, over the shared database file.
async function instance(url: string, send: typeof fetch) {
  const db = await openLocalDatabase(url);
  const federation = createFederation(db, config, send);
  const identity = createIdentity(db, config, {
    onRemove: federation.prepareAccountRemoval, onSessionEnd: federation.prepareSessionEnd,
  });
  const browser = createBrowserSession(db, federation.readSession);
  const factors = createFactors(db, config.secret);
  const mfa = createMfa(db, { factors, browser, federation, issuer: "Casa" });
  return { db, federation, identity, browser, factors, mfa };
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "porto-mfa-"));
  const url = `file:${join(dir, "test.db")}`;
  const notices: { sub: unknown; sid: unknown }[] = [];
  const send = (async (_url: unknown, init?: RequestInit) => {
    const { sub, sid } = decodeJwt((init?.body as URLSearchParams).get("logout_token")!);
    notices.push({ sub, sid });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const first = await instance(url, send);
  await migrate(first.db, { migrationsFolder: "drizzle" });
  const second = await instance(url, send);
  t.after(async () => {
    first.db.$client.close();
    second.db.$client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await first.identity.seed(() => ({ name: "Owner", email: emails.owner, password }));
  const owner = (await first.db.select({ id: user.id }).from(user).get())!.id;
  const { secret, recoveryCodes } = await first.factors.enroll(owner);
  // Creation goes through the use case, as the owner.
  const create = async (email: string, group: "owner" | "community_admin" | "member") =>
    (await first.identity.create(owner, { name: email.split("@")[0], email, password, group })).id;
  const ids = {
    owner, second: await create(emails.second, "owner"), admin: await create(emails.admin, "community_admin"),
    peer: await create(emails.peer, "community_admin"), member: await create(emails.member, "member"),
  };
  return { ...first, one: first, two: second, ids, notices, ownerSecret: secret, ownerCodes: recoveryCodes };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Instance = Fixture["one"];

const code = (secret: Uint8Array, offset = 0) => totp(secret, Date.now() + offset * 30_000);
// A code that is certainly not the one of any accepted step.
async function wrongCode(secret: Uint8Array) {
  const accepted = [await code(secret, -1), await code(secret), await code(secret, 1), await code(secret, 2)];
  return ["000000", "111111", "222222", "333333", "444444"].find((value) => !accepted.includes(value))!;
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  assert.ok(error instanceof IdentityError, `expected an IdentityError, got ${error}`);
  return error;
}
const outcome = (promise: Promise<unknown>) =>
  promise.then(() => "ok", (error: unknown) => (error instanceof IdentityError ? error.code : String(error)));
const tally = (values: string[]) => values.reduce<Record<string, number>>(
  (counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }), {});

const eventTypes = async (context: Fixture, accountId: string) => (await context.db.select().from(authEvents)
  .where(eq(authEvents.accountId, accountId))).map((event) => event.type).filter((type) => type.startsWith("mfa_"));

test("the administrative sign-in requires an enrolled second factor and a fresh code", async (t) => {
  const { identity, ownerSecret, ownerCodes, ids } = await fixture(t);
  const login = (proof?: { code?: string; recoveryCode?: string }, email = emails.owner) => identity.login(email, password, proof);

  const missing = await failure(login());
  assert.deepEqual([missing.status, missing.code], [401, "mfa_required"]);
  const wrong = await failure(login({ code: await wrongCode(ownerSecret) }));
  assert.deepEqual([wrong.status, wrong.code], [401, "invalid_mfa_code"]);
  assert.equal((await failure(login({ code: await code(ownerSecret, 2) }))).code, "invalid_mfa_code", "expired or early");
  assert.equal((await failure(identity.login(emails.owner, "wrong-password-123", { code: await code(ownerSecret) }))).code,
    "invalid_credentials");
  const unenrolled = await failure(login({}, emails.admin));
  assert.deepEqual([unenrolled.status, unenrolled.code], [403, "mfa_setup_required"]);
  assert.equal((await failure(login({}, emails.member))).code, "forbidden");

  const used = await code(ownerSecret);
  const token = `Bearer ${(await login({ code: used })).accessToken}`;
  assert.equal(await identity.authenticate(token), ids.owner);
  assert.equal((await failure(login({ code: used }))).code, "invalid_mfa_code", "reused");
  await login({ recoveryCode: ownerCodes[0] });
  assert.equal((await failure(login({ recoveryCode: ownerCodes[0] }))).code, "invalid_mfa_code");
  assert.equal((await identity.get(ids.owner, ids.owner)).mfaEnabled, true);
  assert.equal((await identity.get(ids.owner, ids.admin)).mfaEnabled, false);
  assert.deepEqual((await identity.list(ids.owner)).users.filter((entry) => entry.mfaEnabled).map((entry) => entry.id), [ids.owner]);
  assert.equal((await identity.edit(ids.owner, ids.admin, { name: "Renamed" })).mfaEnabled, false);
});

test("a factor enrolled again rejects the tokens of the earlier one, and a token without it is rejected", async (t) => {
  const context = await fixture(t);
  const { db, identity, factors, ids, ownerCodes } = context;
  const token = `Bearer ${(await identity.login(emails.owner, password, { recoveryCode: ownerCodes[0] })).accessToken}`;
  await db.transaction((tx) => factors.clear(tx, ids.owner));
  assert.equal((await failure(identity.authenticate(token))).code, "unauthorized");
  await factors.enroll(ids.owner);
  assert.equal((await failure(identity.authenticate(token))).code, "unauthorized");
});

test("a TOTP code and a recovery code each work once across two instances, even at the same time", async (t) => {
  const { one, two, ownerSecret, ownerCodes } = await fixture(t);
  const burst = (proof: { code?: string; recoveryCode?: string }) => Promise.all([one, two, one, two, one, two]
    .map((app) => outcome(app.identity.login(emails.owner, password, proof))));
  assert.deepEqual(tally(await burst({ code: await code(ownerSecret) })), { ok: 1, invalid_mfa_code: 5 });
  assert.deepEqual(tally(await burst({ recoveryCode: ownerCodes[0] })), { ok: 1, invalid_mfa_code: 5 });
});

test("ten wrong codes in 15 minutes block the account on every instance", async (t) => {
  const context = await fixture(t);
  const { db, one, two, ids, ownerSecret, ownerCodes } = context;
  const wrong = await wrongCode(ownerSecret);
  const results = await Promise.all(Array.from({ length: 16 }, (_, index) =>
    outcome((index % 2 ? one : two).identity.login(emails.owner, password, { code: wrong }))));
  assert.deepEqual(tally(results), { invalid_mfa_code: 10, mfa_locked: 6 }, "no attempt is lost or added");
  const blocked = await failure(two.identity.login(emails.owner, password, { recoveryCode: ownerCodes[0] }));
  assert.deepEqual([blocked.status, blocked.code], [429, "mfa_locked"]);
  const wait = Number(blocked.headers?.["Retry-After"]);
  assert.ok(wait > 14 * 60 && wait <= 15 * 60, `Retry-After ${wait}`);
  const events = await eventTypes(context, ids.owner);
  assert.equal(events.filter((type) => type === "mfa_failed").length, 10);
  assert.equal(events.filter((type) => type === "mfa_locked").length, 1);
  assert.equal((await db.select().from(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, ids.owner))).length, 10,
    "a blocked attempt consumes nothing");

  await db.update(mfaLock).set({ lockedUntil: new Date(Date.now() - 1000) });
  await one.identity.login(emails.owner, password, { code: await code(ownerSecret) });
});

// One browser over one instance at a time: it keeps cookies and sends the sign-in form.
function browser() {
  const jar = new Map<string, string>();
  const headers = () => new Headers({
    origin: config.baseURL, ...(jar.size ? { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") } : {}),
  });
  const accept = (setCookie: string[]) => {
    for (const cookie of setCookie.flatMap((value) => value.split(/,(?=\s*[\w.-]+=)/))) {
      const [pair] = cookie.trim().split(";");
      const at = pair.indexOf("=");
      if (/max-age=0(;|$)/i.test(cookie)) jar.delete(pair.slice(0, at));
      else jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
  };
  return {
    headers,
    async signIn(app: Instance, email: string, fields: Record<string, string> = { return_to: "/admin" }, secretWord = password) {
      const response = await app.federation.signIn(
        new Request(`${config.baseURL}/sso/sign-in`, { method: "POST", headers: headers() }), { email, password: secretWord, ...fields });
      if (response) accept(response.headers.getSetCookie());
      return response;
    },
    async secondStep(app: Instance, proof: { code?: string; recoveryCode?: string }) {
      const result = await app.mfa.verifySignIn(
        new Request(`${config.baseURL}/sso/second-factor`, { method: "POST", headers: headers() }), proof);
      if (result.status === "ok") accept([result.setCookie]);
      return result;
    },
  };
}

const sessionsOf = async (context: Fixture, userId: string) =>
  context.db.select().from(session).where(eq(session.userId, userId));

test("an administrator signs in directly, sets up a second factor, and then needs it on each sign-in", async (t) => {
  const context = await fixture(t);
  const { db, one, two, ids, mfa } = context;
  const admin = browser();
  assert.deepEqual(await one.browser.adminSession(admin.headers()), { status: "signed_out" });
  assert.deepEqual(await mfa.beginSetup(admin.headers()), { status: "signed_out" });

  const signedIn = await admin.signIn(one, emails.admin, { return_to: "/admin/members?q=Ana" });
  assert.deepEqual([signedIn!.status, signedIn!.headers.get("location")], [303, "/admin/members?q=Ana"]);
  assert.deepEqual(await two.browser.adminSession(admin.headers()), { status: "mfa_setup" });

  const begun = await one.mfa.beginSetup(admin.headers());
  assert.equal(begun.status, "ok");
  assert.ok(begun.status === "ok");
  assert.equal(new URL(begun.uri).searchParams.get("secret"), begun.secret);
  assert.deepEqual(await two.mfa.beginSetup(admin.headers()), begun, "a reload keeps the scanned secret");
  const secret = base32Decode(begun.secret);
  assert.equal((await one.mfa.confirmSetup(admin.headers(), { code: await wrongCode(secret) })).status, "invalid_code");
  assert.deepEqual(await one.browser.adminSession(admin.headers()), { status: "mfa_setup" }, "nothing is active yet");

  const first = await code(secret);
  const confirmations = await Promise.all([one, two].map((app) => app.mfa.confirmSetup(admin.headers(), { code: first })));
  assert.deepEqual(confirmations.map((result) => result.status).sort(), ["no_setup", "ok"]);
  const confirmed = confirmations.find((result) => result.status === "ok");
  assert.ok(confirmed?.status === "ok" && confirmed.recoveryCodes.length === 10);
  assert.deepEqual(await two.browser.adminSession(admin.headers()),
    { status: "ok", actorId: ids.admin, group: "community_admin", name: "admin", email: emails.admin });
  assert.equal((await one.mfa.beginSetup(admin.headers())).status, "already_enabled");

  const stored = JSON.stringify([await db.select().from(mfaFactor), await db.select().from(mfaRecoveryCode),
    await db.select().from(mfaSetup), await db.select().from(authEvents)]);
  for (const hidden of [begun.secret, ...confirmed.recoveryCodes, first]) {
    assert.ok(!stored.includes(hidden), "the database holds no readable secret or code");
  }

  // A new sign-in creates no session until the second factor succeeds.
  const again = browser();
  const before = (await sessionsOf(context, ids.admin)).length;
  const pending = await again.signIn(two, emails.admin);
  assert.deepEqual([pending!.status, pending!.headers.get("location")], [303, secondFactorPage]);
  assert.equal((await sessionsOf(context, ids.admin)).length, before);
  assert.deepEqual(await one.browser.adminSession(again.headers()), { status: "signed_out" });
  assert.deepEqual(await one.mfa.pendingSignIn(again.headers()), { status: "pending", clientId: null, returnTo: "/admin" });
  assert.equal((await again.secondStep(one, { code: first })).status, "invalid_code", "used at setup");

  const next = await code(secret, 1);
  const cookie = again.headers();
  const steps = await Promise.all([one, two].map((app) => app.mfa.verifySignIn(
    new Request(`${config.baseURL}/sso/second-factor`, { method: "POST", headers: cookie }), { code: next })));
  assert.deepEqual(steps.map((step) => step.status).sort(), ["ok", "restart"], "one challenge, one session");
  assert.equal((await sessionsOf(context, ids.admin)).length, before + 1);
  const done = steps.find((step) => step.status === "ok");
  assert.ok(done?.status === "ok");
  assert.equal(done.redirectTo, "/admin");

  const third = browser();
  await third.signIn(one, emails.admin);
  const recovered = await third.secondStep(two, { recoveryCode: confirmed.recoveryCodes[0].toUpperCase() });
  assert.equal(recovered.status, "ok");
  assert.equal((await one.browser.adminSession(third.headers())).status, "ok");
  assert.equal((await one.mfa.pendingSignIn(third.headers())).status, "none");
  const types = await eventTypes(context, ids.admin);
  for (const type of ["mfa_enabled", "mfa_failed", "mfa_recovery_code_used"]) assert.ok(types.includes(type as never), type);
});

test("a pending sign-in allows five wrong codes within ten minutes, then asks for the password again", async (t) => {
  const context = await fixture(t);
  const { db, one, two, ownerSecret } = context;
  const owner = browser();
  await owner.signIn(one, emails.owner);
  const wrong = await wrongCode(ownerSecret);
  for (let attempt = 1; attempt <= 4; attempt++) {
    assert.deepEqual(await owner.secondStep(attempt % 2 ? one : two, { code: wrong }), { status: "invalid_code" });
  }
  assert.deepEqual(await owner.secondStep(one, { code: wrong }), { status: "restart", reason: "attempts" });
  assert.deepEqual(await owner.secondStep(one, { code: await code(ownerSecret) }), { status: "restart", reason: "expired" });

  await owner.signIn(one, emails.owner);
  await db.update(mfaChallenge).set({ expiresAt: new Date(Date.now() - 1) });
  assert.deepEqual(await owner.secondStep(one, { code: await code(ownerSecret) }), { status: "restart", reason: "expired" });

  // Five more wrong codes reach ten for the account.
  await owner.signIn(two, emails.owner);
  for (let attempt = 1; attempt <= 5; attempt++) await owner.secondStep(one, { code: wrong });
  await owner.signIn(two, emails.owner);
  const blocked = await owner.secondStep(two, { code: await code(ownerSecret) });
  assert.equal(blocked.status, "locked");
  assert.ok(blocked.status === "locked" && blocked.retryAfterSeconds > 0);
  assert.equal((await sessionsOf(context, context.ids.owner)).length, 0);
});

test("a wrong password or destination creates no session and no pending sign-in", async (t) => {
  const context = await fixture(t);
  const { db, one } = context;
  for (const email of [emails.owner, emails.admin]) {
    assert.equal((await browser().signIn(one, email, { return_to: "/admin" }, "wrong-password-123"))!.status, 401);
  }
  for (const return_to of ["//evil.example.test", "/admin/../x", "https://evil.example.test/", ""]) {
    assert.equal(await browser().signIn(one, emails.admin, { return_to }), undefined, return_to);
    assert.equal(await browser().signIn(one, emails.owner, { return_to }), undefined, return_to);
  }
  assert.equal(await browser().signIn(one, emails.admin, {}), undefined);
  assert.equal((await db.select().from(session)).length, 0);
  assert.equal((await db.select().from(mfaChallenge)).length, 0);
  assert.equal((await db.select().from(authEvents).where(and(eq(authEvents.type, "porto_sign_in"), eq(authEvents.outcome, "failure")))).length, 2);
});

test("the panel reads the role, sign-in age, and second factor on every request", async (t) => {
  const context = await fixture(t);
  const { db, one, two, identity, ids, ownerSecret } = context;
  const member = browser();
  await member.signIn(one, emails.member, { return_to: "/account" });
  assert.deepEqual(await one.browser.adminSession(member.headers()), { status: "forbidden" });

  // Promotion: the existing session cannot act before the setup.
  await identity.edit(ids.owner, ids.member, { group: "community_admin" });
  assert.deepEqual(await one.browser.adminSession(member.headers()), { status: "mfa_setup" });

  // A session from before the factor existed has not completed it.
  await context.factors.enroll(ids.member);
  assert.deepEqual(await two.browser.adminSession(member.headers()), { status: "mfa_required" });

  const owner = browser();
  await owner.signIn(one, emails.owner);
  await owner.secondStep(one, { code: await code(ownerSecret) });
  assert.equal((await two.browser.adminSession(owner.headers())).status, "ok");
  await db.update(session).set({ createdAt: new Date(Date.now() - 12 * 60 * 60 * 1000) }).where(eq(session.userId, ids.owner));
  assert.deepEqual(await two.browser.adminSession(owner.headers()), { status: "expired" });
  assert.equal((await one.mfa.status(owner.headers())).status, "expired");
  await db.update(session).set({ createdAt: new Date(), expiresAt: new Date(Date.now() - 1000) }).where(eq(session.userId, ids.owner));
  assert.deepEqual(await two.browser.adminSession(owner.headers()), { status: "signed_out" });
  const forged = new Headers({ cookie: "better-auth.session_token=forged.signature" });
  assert.deepEqual(await one.browser.adminSession(forged), { status: "signed_out" });
});

test("replacing, renewing recovery codes, and removing require the password and a current code", async (t) => {
  const context = await fixture(t);
  const { one, two, ids, factors } = context;
  const member = browser();
  await member.signIn(one, emails.member, { return_to: "/account" });
  const none = { status: "not_enabled" };
  assert.deepEqual(await one.mfa.beginReplace(member.headers(), { password, code: "000000" }), none);
  const setup = await one.mfa.beginSetup(member.headers());
  assert.ok(setup.status === "ok");
  let secret = base32Decode(setup.secret);
  const confirmed = await one.mfa.confirmSetup(member.headers(), { code: await code(secret, -1) });
  assert.ok(confirmed.status === "ok");
  const oldCodes = confirmed.recoveryCodes;
  assert.deepEqual(await one.mfa.status(member.headers()),
    { status: "ok", enabled: true, group: "member", recoveryCodesLeft: 10 });

  for (const operation of ["beginReplace", "createRecoveryCodes", "remove"] as const) {
    const wrongPassword = await one.mfa[operation](member.headers(), { password: "wrong-password-123", recoveryCode: oldCodes[0] });
    assert.deepEqual(wrongPassword, { status: "invalid_password" }, operation);
    assert.deepEqual(await one.mfa[operation](member.headers(), { password }), { status: "invalid_code" }, operation);
    assert.deepEqual(await one.mfa[operation](member.headers(), { password, code: await wrongCode(secret) }),
      { status: "invalid_code" }, operation);
  }
  // Nine failures so far; the account block has its own test.
  await context.db.delete(mfaFailure);

  const renewed = await two.mfa.createRecoveryCodes(member.headers(), { password, code: await code(secret) });
  assert.ok(renewed.status === "ok" && renewed.recoveryCodes.length === 10);
  assert.deepEqual(await one.mfa.createRecoveryCodes(member.headers(), { password, recoveryCode: oldCodes[1] }),
    { status: "invalid_code" }, "the previous set is cancelled");

  const factorId = (await factors.enabled(context.db, ids.member))!.id;
  const replacement = await one.mfa.beginReplace(member.headers(), { password, recoveryCode: renewed.recoveryCodes[0] });
  assert.ok(replacement.status === "ok");
  assert.equal((await one.mfa.beginSetup(member.headers())).status, "already_enabled");
  const newSecret = base32Decode(replacement.secret);
  const replaced = await two.mfa.confirmSetup(member.headers(), { code: await code(newSecret) });
  assert.ok(replaced.status === "ok");
  assert.equal((await factors.enabled(context.db, ids.member))!.id, factorId);
  assert.deepEqual(await factors.verify(ids.member, { recoveryCode: renewed.recoveryCodes[1] }, "sso"), { status: "invalid_code" });
  secret = newSecret;

  assert.deepEqual(await one.mfa.remove(member.headers(), { password, code: await code(secret, 1) }), { status: "ok" });
  assert.deepEqual(await one.mfa.status(member.headers()),
    { status: "ok", enabled: false, group: "member", recoveryCodesLeft: 0 });
  const types = await eventTypes(context, ids.member);
  for (const type of ["mfa_enabled", "mfa_recovery_codes_created", "mfa_replaced", "mfa_disabled"]) {
    assert.ok(types.includes(type as never), type);
  }

  const owner = browser();
  await owner.signIn(one, emails.owner);
  await owner.secondStep(one, { code: await code(context.ownerSecret) });
  assert.deepEqual(await one.mfa.remove(owner.headers(), { password, code: await code(context.ownerSecret, 1) }),
    { status: "required_for_role" });
});

test("wrong passwords when changing the second factor count toward the account block", async (t) => {
  const { one, two, factors, ids } = await fixture(t);
  const member = browser();
  await member.signIn(one, emails.member, { return_to: "/account" });
  const { secret } = await factors.enroll(ids.member);
  const headers = member.headers();
  const guesses = await Promise.all(Array.from({ length: 14 }, async (_, index) =>
    (index % 2 ? one : two).mfa.beginReplace(headers, { password: "wrong-password-123", code: "000000" })));
  assert.equal(guesses.filter(({ status }) => status === "invalid_password").length, 10);
  assert.equal(guesses.filter(({ status }) => status === "locked").length, 4);
  assert.equal((await one.mfa.beginReplace(headers, { password, code: await code(secret) })).status, "locked",
    "while blocked, the answer does not reveal that the password was right");
});

test("a reset removes the factor, ends sessions, and follows the role rules", async (t) => {
  const context = await fixture(t);
  const { db, one, identity, ids, factors } = context;
  for (const id of [ids.second, ids.admin, ids.peer, ids.member]) await factors.enroll(id);
  const reset = (actor: string, target: string) => outcome(identity.resetMfa(actor, target));

  assert.equal(await reset(ids.admin, ids.peer), "forbidden");
  assert.equal(await reset(ids.admin, ids.owner), "user_not_found");
  assert.equal(await reset(ids.admin, ids.admin), "self_mfa_reset");
  assert.equal(await reset(ids.owner, ids.owner), "self_mfa_reset");
  assert.equal(await reset(ids.member, ids.admin), "forbidden");
  assert.equal(await reset(ids.owner, "missing"), "user_not_found");
  assert.equal((await db.select().from(mfaFactor)).length, 5, "rejected resets change nothing");

  const member = browser();
  await member.signIn(one, emails.member, { return_to: "/account" });
  await member.secondStep(one, { code: await code(await factors.secrets.open(ids.member, (await factors.enabled(db, ids.member))!.secret)) });
  const waiting = browser();
  await waiting.signIn(one, emails.member, { return_to: "/account" });
  assert.equal((await sessionsOf(context, ids.member)).length, 1);
  assert.equal(await reset(ids.admin, ids.member), "ok");
  assert.equal((await sessionsOf(context, ids.member)).length, 0);
  assert.equal(await factors.enabled(db, ids.member), undefined);
  assert.equal((await db.select().from(mfaRecoveryCode).where(eq(mfaRecoveryCode.userId, ids.member))).length, 0);
  assert.equal((await waiting.secondStep(one, { code: "000000" })).status, "restart");

  assert.equal(await reset(ids.owner, ids.peer), "ok");
  assert.equal(await reset(ids.owner, ids.second), "ok", "an owner resets any other account");
  assert.equal(await reset(ids.owner, ids.second), "ok", "nothing left to reset");
  assert.equal((await eventTypes(context, ids.second)).filter((type) => type === "mfa_reset").length, 1);

  // Spec 007 visibility: the event's account is the reset account.
  const history = createHistory(db);
  const resets = async (actor: string) => (await history.list(actor, historyFilter.parse({ type: "mfa_reset" }))).events
    .map((event) => [event.account?.id, event.actor?.id ?? null]);
  assert.deepEqual((await resets(ids.owner)).sort(), [[ids.member, ids.admin], [ids.peer, ids.owner], [ids.second, ids.owner]].sort());
  assert.deepEqual((await resets(ids.admin)).sort(), [[ids.member, ids.admin], [ids.peer, null]].sort(),
    "no owner as account or actor");
});

test("the operator command recovers only an owner", async (t) => {
  const context = await fixture(t);
  const { db, one, identity, ids, ownerSecret, factors } = context;
  const owner = browser();
  await owner.signIn(one, emails.owner);
  await owner.secondStep(one, { code: await code(ownerSecret) });
  await factors.enroll(ids.admin);
  assert.equal(await identity.resetOwnerMfa(emails.admin), "not_an_owner");
  assert.equal(await identity.resetOwnerMfa("nobody@example.test"), "not_an_owner");
  assert.ok(await factors.enabled(db, ids.admin));
  assert.equal(await identity.resetOwnerMfa(" OWNER@example.test "), "reset");
  assert.equal(await factors.enabled(db, ids.owner), undefined);
  assert.equal((await sessionsOf(context, ids.owner)).length, 0);
  assert.equal(await identity.resetOwnerMfa(emails.owner), "not_enabled");
  const [event] = await db.select().from(authEvents).where(eq(authEvents.type, "mfa_reset"));
  assert.deepEqual([event.accountId, event.actorId, event.details], [ids.owner, null, { via: "operator" }]);
});

test("a sign-in started by an application completes the second factor and returns there", async (t) => {
  const context = await fixture(t);
  const { one, two, ids, ownerSecret, factors, notices } = context;
  const client = await one.federation.register(ids.owner, {
    name: "Forum", redirectUris: ["https://forum.example.test/callback"], allowedScopes: ["openid"],
    backchannelLogoutUri: config.logoutUrls[0], postLogoutRedirectUris: [],
  });
  const verifier = "v".repeat(43);
  const authorize = new URL(`${config.baseURL}/oauth/authorize`);
  authorize.search = new URLSearchParams({
    client_id: client.client_id, redirect_uri: "https://forum.example.test/callback", response_type: "code", scope: "openid",
    state: "from-app", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }).toString();
  const begin = async () => {
    const response = await one.federation.handle(new Request(authorize, { headers: { accept: "text/html" } }));
    return new URL(response.headers.get("location")!, config.baseURL).search.slice(1);
  };
  const exchange = async (location: string) => {
    const callback = new URL(location);
    assert.equal(callback.origin + callback.pathname, "https://forum.example.test/callback");
    assert.equal(callback.searchParams.get("state"), "from-app");
    const response = await one.federation.handle(new Request(`${config.baseURL}/oauth/token`, {
      method: "POST",
      headers: { authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}` },
      body: new URLSearchParams({
        grant_type: "authorization_code", code: callback.searchParams.get("code")!, code_verifier: verifier,
        redirect_uri: "https://forum.example.test/callback",
      }),
    }));
    assert.equal(response.status, 200);
    return decodeJwt((await response.json()).id_token);
  };

  // An administrator without a second factor still uses applications; that session cannot open the panel.
  const admin = browser();
  const direct = await admin.signIn(one, emails.admin, { oauth_query: await begin() });
  await exchange(direct!.headers.get("location")!);
  assert.deepEqual(await one.browser.adminSession(admin.headers()), { status: "mfa_setup" });

  const owner = browser();
  const forged = new URLSearchParams(await begin());
  forged.set("redirect_uri", "https://evil.example.test/callback");
  const rejected = await owner.signIn(one, emails.owner, { oauth_query: forged.toString() });
  assert.ok(rejected!.status >= 400);
  assert.equal((await one.mfa.pendingSignIn(owner.headers())).status, "none");

  const pending = await owner.signIn(two, emails.owner, { oauth_query: await begin() });
  assert.equal(pending!.headers.get("location"), secondFactorPage);
  assert.equal((await sessionsOf(context, ids.owner)).length, 0);
  assert.deepEqual(await one.mfa.pendingSignIn(owner.headers()),
    { status: "pending", clientId: client.client_id, returnTo: null });
  assert.equal((await owner.secondStep(one, { code: await wrongCode(ownerSecret) })).status, "invalid_code");
  const done = await owner.secondStep(one, { code: await code(ownerSecret) });
  assert.ok(done.status === "ok", done.status);
  assert.equal((await exchange(done.redirectTo)).sub, ids.owner);
  assert.equal((await one.browser.adminSession(owner.headers())).status, "ok");

  // A reset tells the connected application that the session ended.
  await factors.enroll(ids.member);
  const member = browser();
  await member.signIn(one, emails.member, { oauth_query: await begin() });
  const secret = await factors.secrets.open(ids.member, (await factors.enabled(context.db, ids.member))!.secret);
  const signedIn = await member.secondStep(two, { code: await code(secret) });
  assert.ok(signedIn.status === "ok");
  await exchange(signedIn.redirectTo);
  const [{ id: sessionId }] = await sessionsOf(context, ids.member);
  await one.identity.resetMfa(ids.owner, ids.member);
  assert.deepEqual(notices, [{ sub: ids.member, sid: sessionId }]);
});
