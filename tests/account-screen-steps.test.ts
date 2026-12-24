// The logic behind the invitation, verification, recovery and "Minha conta" Server Actions, against the real
// services. Who may do what is covered with the services; here it is what each answer says on screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptStep, confirmEmailStep, passwordStep, recoveryStep, resetStep, sendVerificationStep,
} from "../app/sso/_lib/account-steps";
import { changeStep } from "../app/sso/_lib/steps";
import { createMfa } from "../src/mfa/service";
import { totp } from "../src/mfa/totp";
import { emails, fixture, newPassword, password } from "./accounts-support";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

test("accepting an invitation names each wrong field, and works once", async (t) => {
  const porto = await fixture(t);
  await porto.invitations.create(porto.ids.owner, { email: "ana@example.test", group: "member" });
  const token = await porto.token("invitation", "ana@example.test");

  assert.deepEqual(await acceptStep(porto.invitations, form({ token, name: " ", password: "short" })), {
    status: "errors",
    errors: {
      name: "Digite seu nome, com até 100 caracteres.",
      password: "A senha precisa ter de 12 a 128 caracteres.",
    },
  });
  assert.deepEqual(await acceptStep(porto.invitations, form({ token, name: "Ana Lima", password })), { status: "done" });
  assert.deepEqual(await acceptStep(porto.invitations, form({ token, name: "Ana Lima", password })), { status: "invalid" });
  assert.deepEqual(await acceptStep(porto.invitations, form({})), { status: "invalid" });
});

test("confirming an address and resetting a password answer for dead links and short passwords", async (t) => {
  const porto = await fixture(t);
  await porto.accounts.sendVerification(porto.ids.owner, porto.ids.unverified);
  const verification = await porto.token("email_verification", emails.unverified);
  assert.deepEqual(await confirmEmailStep(porto.accounts, form({ token: verification })), { status: "done" });
  assert.deepEqual(await confirmEmailStep(porto.accounts, form({ token: verification })), { status: "invalid" });

  assert.deepEqual(await recoveryStep(porto.accounts, form({ email: "not an address" })),
    { status: "errors", errors: { email: "Digite um e-mail válido, como nome@exemplo.com." } });
  assert.deepEqual(await recoveryStep(porto.accounts, form({ email: emails.member, return_to: "/account" })),
    { status: "sent" });
  assert.deepEqual(await recoveryStep(porto.accounts, form({ email: "nobody@example.test" })), { status: "sent" });
  const token = await porto.token("password_recovery", emails.member);
  assert.deepEqual(await resetStep(porto.accounts, form({ token, password: "short" })),
    { status: "errors", errors: { password: "A senha precisa ter de 12 a 128 caracteres." } });
  assert.deepEqual(await resetStep(porto.accounts, form({ token, password: newPassword })),
    { status: "done", redirectTo: "/sso/sign-in?return_to=%2Faccount" });
  assert.deepEqual(await resetStep(porto.accounts, form({ token, password: newPassword })), { status: "invalid" });
});

test("sending a verification link and changing the password say what happened", async (t) => {
  const porto = await fixture(t);
  const headers = await porto.signIn(emails.unverified);
  assert.deepEqual(await sendVerificationStep(porto.accounts, headers), { status: "sent" });
  assert.deepEqual(await sendVerificationStep(porto.accounts, new Headers()), { status: "signed_out" });
  await porto.accounts.sendOwnVerification(headers);
  await porto.accounts.sendOwnVerification(headers);
  const limited = await sendVerificationStep(porto.accounts, headers);
  assert.equal(limited.status, "message");
  assert.match((limited as { message: string }).message, /Aguarde \d+ minutos/);
  await porto.breakEmail();

  const change = (currentPassword: string, next: string, on = headers) =>
    passwordStep(porto.accounts, on, form({ currentPassword, newPassword: next }));
  assert.deepEqual(await change("", "short"), {
    status: "errors",
    errors: { currentPassword: "Digite sua senha atual.", newPassword: "A senha precisa ter de 12 a 128 caracteres." },
  });
  assert.deepEqual(await change("not-the-password", newPassword),
    { status: "errors", errors: { currentPassword: "Senha atual incorreta." } });
  assert.deepEqual(await change(password, newPassword), { status: "done" });
  assert.deepEqual(await change(newPassword, password, new Headers()), { status: "signed_out" });
  for (let index = 0; index < 9; index++) await change("not-the-password", password);
  const locked = await change(newPassword, password);
  assert.match((locked as { message: string }).message, /Muitas tentativas/);
});

test("a member removes the second factor with the password and a code; an administrator cannot", async (t) => {
  const porto = await fixture(t);
  const mfa = createMfa(porto.db, {
    factors: porto.factors, browser: porto.browser, federation: porto.federation, issuer: "Casa",
  });
  const enrolled = async (address: string, id: string) => {
    const { secret } = await porto.factors.enroll(id);
    return { headers: await porto.signIn(address), code: () => totp(secret, Date.now() + 30_000) };
  };
  const member = await enrolled(emails.member, porto.ids.member);
  assert.deepEqual(await changeStep(mfa, member.headers, "remove", form({ password: "not-the-password", code: "000000" })),
    { status: "error", field: "password", message: "Senha incorreta." });
  assert.deepEqual(await changeStep(mfa, member.headers, "remove", form({ password, code: await member.code() })),
    { status: "removed" });
  assert.equal((await mfa.status(member.headers) as { enabled: boolean }).enabled, false);

  const admin = await enrolled(emails.admin, porto.ids.admin);
  assert.deepEqual(await changeStep(mfa, admin.headers, "remove", form({ password, code: await admin.code() })),
    { status: "error", message: "Contas de administração não podem remover o segundo fator." });
});
