// The logic behind the sign-in, setup and security screens' Server Actions, against the real services.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { destinationName, groupSecret, signInNotice, waitText } from "../app/sso/_lib/copy";
import { qrSvg } from "../app/sso/_lib/qr";
import { changeStep, confirmStep, forAdministrator, secondStep } from "../app/sso/_lib/steps";
import { createBrowserSession } from "../src/identity/browser-session";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation, secondFactorPage } from "../src/identity/federation";
import { session as sessions } from "../src/identity/federation-schema";
import { mfaChallenge, mfaFailure, user } from "../src/identity/schema";
import { createIdentity } from "../src/identity/service";
import { createFactors } from "../src/mfa/factors";
import { createMfa } from "../src/mfa/service";
import { base32Decode, totp } from "../src/mfa/totp";

const config = {
  baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900, logoutUrls: [],
};
const password = "test-only-password-123";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "porto-second-factor-"));
  const db = await openLocalDatabase(`file:${join(dir, "test.db")}`);
  t.after(async () => {
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const federation = createFederation(db, config);
  const identity = createIdentity(db, config);
  const browser = createBrowserSession(db, federation.readSession);
  const factors = createFactors(db, config.secret);
  const mfa = createMfa(db, { factors, browser, federation, issuer: "Casa" });
  await identity.seed(() => ({ name: "Owner", email: "owner@example.test", password }));
  const owner = (await db.select({ id: user.id }).from(user).get())!.id;

  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries(fields)) data.set(name, value);
    return data;
  };
  const request = (cookie: string) => new Request(`${config.baseURL}${secondFactorPage}`, {
    method: "POST", headers: { cookie, origin: config.baseURL },
  });
  const cookieOf = (response: Response) => response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  /** The password step of a direct sign-in: returns the cookies of the next page. */
  async function withPassword(email = "owner@example.test") {
    const response = await federation.signIn(request(""), { email, password, return_to: "/admin/members" });
    assert.ok(response);
    return cookieOf(response);
  }
  return { db, federation, identity, browser, factors, mfa, owner, form, request, cookieOf, withPassword };
}

const code = (secret: Uint8Array, offset = 0) => totp(secret, Date.now() + offset * 30_000);
async function wrongCode(secret: Uint8Array) {
  const accepted = await Promise.all([-1, 0, 1, 2].map((offset) => code(secret, offset)));
  return ["000000", "111111", "222222", "333333", "444444"].find((value) => !accepted.includes(value))!;
}

test("the screens name the destination, the wait and the expired session in words", () => {
  assert.equal(destinationName("/admin"), "a administração");
  assert.equal(destinationName("/admin/members?q=a"), "a administração");
  assert.equal(destinationName("/account"), "sua conta");
  assert.equal(waitText(1), "1 segundo");
  assert.equal(waitText(10), "10 segundos");
  assert.equal(waitText(60), "1 minuto");
  assert.equal(waitText(899), "15 minutos");
  assert.equal(groupSecret("ABCDEFGHIJ"), "ABCD EFGH IJ");

  assert.equal(signInNotice(undefined), undefined);
  assert.match(signInNotice({ expired: true, factor: true, verified: true })!, /sessão expirou/);
  assert.match(signInNotice({ expired: false, factor: true, verified: false })!, /segundo fator/);
  assert.equal(signInNotice({ expired: false, factor: true, verified: true }), undefined);
  assert.equal(signInNotice({ expired: false, factor: false, verified: false }), undefined);
});

test("the QR code is an SVG drawing that does not spell out the secret", () => {
  const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
  const svg = qrSvg(`otpauth://totp/Casa:a%40example.test?secret=${secret}&issuer=Casa`);
  assert.match(svg, /^<svg[^>]+viewBox="0 0 \d+ \d+"/);
  assert.ok(!svg.includes(secret) && !svg.includes("otpauth") && !svg.includes("example.test"));
});

test("the second step refuses what cannot be a code without counting it, then signs in once", async (t) => {
  const { db, federation, factors, owner, form, request, withPassword } = await fixture(t);
  const { secret, recoveryCodes } = await factors.enroll(owner);
  const cookie = await withPassword();
  const step = (fields: Record<string, string>) => secondStep(federation, request(cookie), form(fields));

  for (const fields of [{ code: "" }, { code: "12345" }, { code: "abcdef" }, { recoveryCode: "abc" }, {}]) {
    assert.equal((await step(fields as Record<string, string>)).status, "error", JSON.stringify(Object.keys(fields)));
  }
  assert.equal((await db.select().from(mfaFailure)).length, 0);

  const wrong = await step({ code: await wrongCode(secret) });
  assert.equal(wrong.status, "error");
  assert.match((wrong as { message: string }).message, /Código incorreto ou já usado/);
  const wrongRecovery = await step({ recoveryCode: "aaaaa-aaaaa" });
  assert.match((wrongRecovery as { message: string }).message, /recuperação incorreto/);

  // Authenticator apps copy the code with a space in the middle.
  const current = await code(secret);
  const done = await step({ code: ` ${current.slice(0, 3)} ${current.slice(3)} ` });
  assert.equal(done.status, "ok");
  assert.ok(done.status === "ok" && done.redirectTo === "/admin/members" && /session_token=/.test(done.setCookie));
  const again = await step({ recoveryCode: recoveryCodes[0] });
  assert.equal(again.status, "restart");
});

test("the second step asks for the password again after 5 wrong codes or 10 minutes, and says how long a block lasts", async (t) => {
  const { db, federation, factors, owner, form, request, withPassword } = await fixture(t);
  const { secret } = await factors.enroll(owner);
  const attempt = async (cookie: string) => secondStep(federation, request(cookie), form({ code: await wrongCode(secret) }));

  let cookie = await withPassword();
  for (let count = 0; count < 4; count++) assert.equal((await attempt(cookie)).status, "error");
  const fifth = await attempt(cookie);
  assert.ok(fifth.status === "restart" && /códigos incorretos/.test(fifth.message));

  cookie = await withPassword();
  await db.update(mfaChallenge).set({ expiresAt: new Date(Date.now() - 1000) });
  const expired = await attempt(cookie);
  assert.ok(expired.status === "restart" && /tempo/.test(expired.message));

  cookie = await withPassword();
  for (let count = 0; count < 5; count++) await attempt(cookie);
  const locked = await attempt(await withPassword());
  assert.ok(locked.status === "error" && /Aguarde 15 minutos/.test(locked.message), JSON.stringify(locked));
});

/** A signed-in owner without a second factor, and the headers its browser would send. */
async function signedIn(context: Awaited<ReturnType<typeof fixture>>) {
  return new Headers({ cookie: await context.withPassword(), origin: config.baseURL });
}

test("confirming the setup returns the recovery codes once", async (t) => {
  const context = await fixture(t);
  const { db, mfa, form } = context;
  const headers = await signedIn(context);
  const begun = await mfa.beginSetup(headers);
  assert.equal(begun.status, "ok");
  const secret = base32Decode((begun as { secret: string }).secret);

  assert.equal((await confirmStep(mfa, headers, form({ code: "12" }))).status, "error");
  assert.equal((await confirmStep(mfa, headers, form({ code: await wrongCode(secret) }))).status, "error");
  const done = await confirmStep(mfa, headers, form({ code: await code(secret) }));
  assert.ok(done.status === "codes" && done.recoveryCodes.length === 10);
  assert.equal((await confirmStep(mfa, headers, form({ code: await code(secret, 1) }))).status, "stale");

  await db.update(sessions).set({ createdAt: new Date(Date.now() - 13 * 3_600_000) });
  assert.deepEqual(await confirmStep(mfa, headers, form({ code: await code(secret, 1) })), { status: "denied", reason: "expired" });
  assert.deepEqual(await confirmStep(mfa, new Headers(), form({ code: "123456" })), { status: "denied", reason: "signed_out" });
});

test("replacing the factor and creating codes need the password and a current proof", async (t) => {
  const context = await fixture(t);
  const { db, mfa, factors, owner, form, federation, request, withPassword, cookieOf } = context;
  const { secret, recoveryCodes } = await factors.enroll(owner);
  const pending = await withPassword();
  const done = await secondStep(federation, request(pending), form({ recoveryCode: recoveryCodes[0] }));
  assert.ok(done.status === "ok");
  const response = new Response(null, { headers: done.setCookie.split(/,(?=\s*[\w.-]+=)/).map((value) => ["set-cookie", value.trim()] as [string, string]) });
  const headers = new Headers({ cookie: cookieOf(response) });
  const change = (intent: "replace" | "codes", fields: Record<string, string>) => changeStep(mfa, headers, intent, form(fields));

  const noPassword = await change("codes", { password: "", code: await code(secret) });
  assert.ok(noPassword.status === "error" && noPassword.field === "password");
  const badPassword = await change("codes", { password: "not-the-password", code: await code(secret) });
  assert.ok(badPassword.status === "error" && badPassword.field === "password");
  const badProof = await change("codes", { password, code: await wrongCode(secret) });
  assert.ok(badProof.status === "error" && badProof.field === "proof");

  const created = await change("codes", { password, recoveryCode: recoveryCodes[1] });
  assert.ok(created.status === "codes" && created.recoveryCodes.length === 10 && !created.recoveryCodes.includes(recoveryCodes[2]));

  const replaced = await change("replace", { password, code: await code(secret, 1) });
  assert.equal(replaced.status, "scan");
  assert.ok(replaced.status === "scan" && replaced.qr.startsWith("<svg") && !replaced.qr.includes(replaced.secret));
  const next = base32Decode((replaced as { secret: string }).secret);
  assert.equal((await confirmStep(mfa, headers, form({ code: await code(next) }))).status, "codes");

  await db.delete(sessions).where(eq(sessions.userId, owner));
  assert.deepEqual(await change("codes", { password, code: await code(next, 1) }), { status: "denied", reason: "signed_out" });
});

test("the panel's security actions run only for an administrator who completed the second factor", async () => {
  let ran = 0;
  const run = async () => { ran++; return { status: "stale" as const }; };
  for (const status of ["signed_out", "expired", "forbidden", "mfa_setup", "mfa_required"] as const) {
    assert.deepEqual(await forAdministrator(async () => ({ status }), run), { status: "denied", reason: status });
  }
  assert.equal(ran, 0);
  const allowed = async () => ({ status: "ok" as const, actorId: "a", group: "owner" as const, name: "n", email: "e" });
  assert.deepEqual(await forAdministrator(allowed, run), { status: "stale" });
  assert.equal(ran, 1);
});
