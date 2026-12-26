// Spec 005 screens in Chromium: invitation, verification, recovery and "Minha conta". Links are read from the
// server's outbox. Set PORTO_TEST_SHOTS to a directory to keep screenshots.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createRemoteJWKSet } from "jose";
import type { Page } from "playwright";
import { createRelyingParty, relyingPartyServer } from "../../scripts/reference-relying-party.mjs";
import { accountLink, invitation, user } from "../../src/identity/schema";
import { latestToken, messagesTo, serverLog, withAccounts } from "../functional/accounts-support";
import { enableMfa, withDatabase } from "../functional/mfa-support";
import { startPorto } from "../functional/server";
import {
  createGrant, createResource, createUser, entitlementClient, ownerId, setting, unique,
} from "../functional/support";
import {
  enterSecondFactor, launchChromium, nextCode, reviewScreen, setUpSecondFactor, signInThrough, submitPassword, tabTo,
} from "./support";
import { fromDevServer } from "./page-errors";

const origin = setting("PORTO_TEST_ORIGIN");
const shots = process.env.PORTO_TEST_SHOTS;
const newSecret = () => randomBytes(18).toString("base64url");
const address = (name: string) => `${name}-${unique()}@example.test`;
/** Everything that must never reach the log or an address. */
const secrets: string[] = [];
const errors: string[] = [];

let chromium: Awaited<ReturnType<typeof launchChromium>>;
let server: Awaited<ReturnType<typeof relyingPartyServer>>;
let app: ReturnType<typeof server.add>;
let resource: Awaited<ReturnType<typeof createResource>>;

before(async () => {
  // Its own port: the logout address is only registered, and no notice is tested here.
  server = await relyingPartyServer({
    key: readFileSync(setting("PORTO_TEST_TLS_KEY")), cert: readFileSync(setting("PORTO_TEST_TLS_CERT")),
  });
  resource = await createResource();
  app = server.add("accounts", "ok", { scope: "openid entitlements", requiredEntitlement: resource.key });
  const client = await entitlementClient([resource.id], { redirectUris: [app.redirectUri] });
  const metadata = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
  Object.assign(app, { issuer: origin, metadata, keys, clientId: client.id, clientSecret: client.secret });
  app.party = createRelyingParty({ issuer: origin, clientId: client.id, keys });
  chromium = await launchChromium();
});

after(async () => {
  await chromium?.close();
  server?.close();
});

async function browser(width = 360) {
  const { page } = await chromium.session();
  await page.setViewportSize({ width, height: 800 });
  page.on("pageerror", (error) => {
    if (!fromDevServer(error.message)) errors.push(`${new URL(page.url()).pathname}: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource|ERR_FAILED|WebSocket/.test(message.text())) {
      errors.push(`${new URL(page.url()).pathname}: ${message.text().slice(0, 500)}`);
    }
  });
  return page;
}

async function visit(page: Page, path: string) {
  const response = await page.goto(`${origin}${path}`);
  await page.waitForLoadState("networkidle");
  return response!;
}

const path = (page: Page) => new URL(page.url()).pathname;
const heading = (page: Page, name: string) => page.getByRole("heading", { name }).waitFor();
const fieldError = (page: Page, text: string) => page.locator("[data-slot=field-error]").filter({ hasText: text });
/** The error summary: Next's route announcer is an alert too. */
const summary = (page: Page) => page.locator("[role=alert]:has(ul)");
const focused = (page: Page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent);
const review = (page: Page, state: string) => reviewScreen(page, state, shots);

async function signInToAccount(page: Page, account: { email: string; password: string }) {
  await visit(page, "/account");
  await submitPassword(page, account);
  await page.waitForURL(`${origin}/account`);
  await page.waitForLoadState("networkidle");
}

async function verified(group: "member" | "community_admin" = "member") {
  const person = await createUser(group);
  await withDatabase((db) => db.update(user).set({ emailVerified: true }).where(eq(user.id, person.id)));
  return person;
}

async function invite(email: string) {
  const inviter = await ownerId();
  const sent = await withAccounts(({ invitations }) => invitations.create(inviter, { email, group: "member" }));
  return { id: sent.id, inviter, token: await latestToken(email, "invitation") };
}

/** Opens a link's page and checks what every one of them promises. */
async function openLink(page: Page, link: string, token: string) {
  const requests: { url: string; sent: string }[] = [];
  page.on("request", (request) => {
    requests.push({ url: request.url(), sent: `${request.url()} ${JSON.stringify(request.headers())}` });
  });
  const response = await visit(page, `${link}?token=${token}`);
  assert.match(response.headers()["cache-control"], /no-store/);
  // The header, not only the tag: Next preloads the page's assets before the browser reads the tag.
  assert.equal(response.headers()["referrer-policy"], "no-referrer");
  assert.equal(await page.locator("meta[name=referrer]").getAttribute("content"), "no-referrer");
  assert.match(await page.locator("meta[name=robots]").getAttribute("content") ?? "", /noindex/);
  const forgotten = () => page.waitForFunction((value) => !JSON.stringify(history.state).includes(value)
    && !location.href.includes(value), token, { timeout: 5000 });
  await forgotten();
  const opened = requests.length;
  return {
    /** Still gone, also after an action answered. */
    forgotten,
    /** Only opening the link carries the token in an address or a header; the form sends it in its body. */
    check() {
      assert.ok(requests.length > opened, "the page sent its form");
      assert.deepEqual(requests.filter(({ sent }) => sent.includes(token)).map(({ url }) => new URL(url).pathname), [link]);
      assert.deepEqual(requests.filter(({ url }) => !url.startsWith(`${origin}/`) && !url.startsWith("data:")
        && !url.startsWith(appHome())).map(({ url }) => new URL(url).origin), []);
    },
  };
}

const appHome = () => `${app.origin}/${app.name}/`;
async function signInToApp(page: Page, account: { email: string; password: string }) {
  await page.goto(appHome());
  await signInThrough(page, () => page.getByRole("link", { name: "Entrar" }).click(), new RegExp(`^${appHome()}$`), account);
  return JSON.parse(await page.locator("#entitlements").textContent() ?? "") as string[];
}

test("an invited person accepts by keyboard, signs in to the application, and has no access until given", async () => {
  const email = address("invited");
  const { token } = await invite(email);
  const password = newSecret();
  secrets.push(token, password);
  const page = await browser();
  const link = await openLink(page, "/invite", token);
  await heading(page, "Aceite seu convite");
  const invited = page.getByLabel("E-mail");
  assert.deepEqual([await invited.inputValue(), await invited.getAttribute("readonly")], [email, ""]);
  await review(page, "invite");

  // Opening changed nothing: a second visitor, as a mail scanner is, finds the same form.
  const scanner = await browser();
  await visit(scanner, `/invite?token=${token}`);
  await scanner.getByRole("button", { name: "Criar minha conta" }).waitFor();

  const name = page.getByLabel("Nome");
  const typed = page.getByLabel("Senha", { exact: true });
  await tabTo(page, name);
  await tabTo(page, typed);
  await page.keyboard.type("curta");
  await page.keyboard.press("Enter");
  await summary(page).waitFor();
  assert.match(await focused(page) ?? "", /Digite seu nome.*A senha precisa/);
  await fieldError(page, "A senha precisa ter de 12 a 128 caracteres.").waitFor();
  assert.equal(await name.getAttribute("aria-invalid"), "true");
  assert.equal(await typed.inputValue(), "", "a password does not stay after an error");
  await review(page, "invite-errors");
  await tabTo(page, page.getByRole("link", { name: "Digite seu nome, com até 100 caracteres." }));
  await page.keyboard.press("Enter");
  assert.equal(await focused(page), "campo-name");

  await page.keyboard.type("Ana Lima");
  await tabTo(page, typed);
  await page.keyboard.type(password);
  await page.keyboard.press("Enter");
  await heading(page, "Sua conta está pronta");
  await page.getByText("A comunidade define o que você pode acessar.").waitFor();
  await review(page, "invite-done");
  await link.forgotten();
  link.check();
  assert.deepEqual((await page.context().cookies()).filter((cookie) => cookie.name.includes("session")), [], "not signed in");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByText("Este link não vale mais.").waitFor();

  const member = await browser();
  assert.deepEqual(await signInToApp(member, { email, password }), []);
  assert.equal((await member.goto(`${appHome()}protected`))?.status(), 403);
  const id = await withDatabase(async (db) => (await db.select({ id: user.id }).from(user).where(eq(user.email, email)).get())!.id);
  await createGrant(resource.id, { userId: id });
  assert.deepEqual(await signInToApp(member, { email, password }), [resource.key]);
  assert.equal((await member.goto(`${appHome()}protected`))?.status(), 200);
});

test("expired, used, replaced and canceled links say the same, with each page's next step", async () => {
  const inviter = await ownerId();
  const expire = (email: string) => withDatabase((db) => db.update(accountLink).set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(accountLink.email, email)));

  const canceled = await invite(address("canceled"));
  await withAccounts(({ invitations }) => invitations.cancel(inviter, canceled.id));
  const replaced = await invite(address("replaced"));
  await withAccounts(({ invitations }) => invitations.resend(inviter, replaced.id));
  const expired = await invite(address("expired"));
  await withDatabase(async (db) => {
    await db.update(accountLink).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(accountLink.invitationId, expired.id));
    await db.update(invitation).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invitation.id, expired.id));
  });
  const used = await invite(address("used"));
  await withAccounts(({ invitations }) => invitations.accept(used.token, { name: "Usada", password: newSecret() }));

  const person = await createUser();
  const send = () => withAccounts(({ accounts }) => accounts.sendVerification(inviter, person.id));
  await send();
  const oldVerification = await latestToken(person.email, "email_verification");
  await send();
  const staleVerification = await latestToken(person.email, "email_verification");
  await expire(person.email);

  const page = await browser();
  const links: [string, string, string][] = [
    ["/invite", canceled.token, "Peça um novo convite à administração da comunidade."],
    ["/invite", replaced.token, "Peça um novo convite à administração da comunidade."],
    ["/invite", expired.token, "Peça um novo convite à administração da comunidade."],
    ["/invite", used.token, "Peça um novo convite à administração da comunidade."],
    ["/verify-email", oldVerification, "Entre em Minha conta para enviar um novo link de confirmação."],
    ["/verify-email", staleVerification, "Entre em Minha conta para enviar um novo link de confirmação."],
    ["/reset-password", "0".repeat(64), "Peça um novo link de recuperação."],
    ["/reset-password", "not-a-token", "Peça um novo link de recuperação."],
  ];
  const messages = new Set<string>();
  for (const [link, token, next] of links) {
    await visit(page, `${link}?token=${token}`);
    await page.getByText(next).waitFor();
    messages.add(await page.locator("[role=alert]").filter({ hasText: "link" }).innerText());
    assert.equal(await page.locator("input[type=password]").count(), 0);
  }
  assert.equal(messages.size, 1, "one message");
  await review(page, "reset-invalid");
  await visit(page, `/invite?token=${used.token}`);
  await review(page, "invite-invalid");
  await visit(page, "/verify-email");
  await page.getByText("Este link não vale mais.").waitFor();
  await review(page, "verify-invalid");
});

test("a person verifies the address from Minha conta, and opening the link changes nothing", async () => {
  const person = await createUser();
  const page = await browser();
  await signInToAccount(page, person);
  await heading(page, "Minha conta");
  await page.getByText("E-mail não confirmado").waitFor();
  await page.getByText(person.email, { exact: true }).waitFor();
  await review(page, "account-unverified");
  await tabTo(page, page.getByRole("button", { name: "Enviar link de confirmação" }));
  await page.keyboard.press("Enter");
  await page.getByText(`Enviamos um link para ${person.email}. Ele vale por 24 horas.`).waitFor();
  const token = await latestToken(person.email, "email_verification");
  secrets.push(token);

  const other = await browser();
  const link = await openLink(other, "/verify-email", token);
  await other.getByText(person.email).waitFor();
  await review(other, "verify");
  await visit(page, "/account");
  await page.getByText("E-mail não confirmado").waitFor();
  await tabTo(other, other.getByRole("button", { name: "Confirmar e-mail" }));
  await other.keyboard.press("Enter");
  await heading(other, "E-mail confirmado");
  await review(other, "verify-done");
  await link.forgotten();
  link.check();
  await visit(page, "/account");
  await page.getByText("E-mail confirmado").waitFor();
  assert.equal(await page.getByRole("button", { name: "Enviar link de confirmação" }).count(), 0);
});

test("recovery started in an application returns the person to it, with the same answer for anyone", async () => {
  const person = await verified();
  const password = newSecret();
  secrets.push(password);
  const page = await browser();
  await page.goto(appHome());
  await page.getByRole("link", { name: "Entrar" }).click();
  await page.waitForURL((url) => url.pathname === "/sso/sign-in");
  await page.waitForLoadState("networkidle");
  const signed = new URL(page.url()).searchParams.get("sig");
  assert.equal(await page.getByText("Criar conta").count(), 0);
  await page.getByLabel("E-mail").fill(person.email);
  await page.getByLabel("Senha", { exact: true }).fill("not-the-password");
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.getByText("E-mail ou senha incorretos.").waitFor();
  assert.equal(await page.getByLabel("E-mail").inputValue(), person.email, "the address stays after an error");
  await review(page, "sign-in-application");

  await page.getByRole("link", { name: "Esqueci minha senha" }).click();
  await heading(page, "Recuperar senha");
  await page.waitForLoadState("networkidle");
  assert.equal(new URL(page.url()).searchParams.get("sig"), signed, "the signed request is carried");
  await review(page, "recovery");
  const email = page.getByLabel("E-mail");
  const send = page.getByRole("button", { name: /Enviar link por e-mail|Enviando/ });
  await email.fill("ana@");
  await send.click();
  await fieldError(page, "Digite um e-mail válido").waitFor();
  assert.equal(await email.inputValue(), "ana@");
  await review(page, "recovery-error");

  let posts = 0;
  page.on("request", (request) => { if (request.method() === "POST") posts += 1; });
  await email.fill(person.email);
  const started = performance.now();
  await email.press("Enter");
  await page.getByText("Isso leva alguns segundos.").waitFor();
  assert.equal(await fieldError(page, "Digite um e-mail válido").count(), 0, "the earlier error is gone");
  assert.equal(await send.isDisabled(), true);
  await email.press("Enter");
  await review(page, "recovery-pending");
  await heading(page, "Confira seu e-mail");
  assert.ok(performance.now() - started >= 3900);
  assert.equal(posts, 1, "one request");
  const answer = "Se houver uma conta com este e-mail, enviaremos um link.";
  await page.getByText(answer).waitFor();
  await review(page, "recovery-sent");

  const token = await latestToken(person.email, "password_recovery");
  secrets.push(token);

  // Asking again: the same words for an address without an account.
  await page.getByRole("button", { name: "Pedir outro link" }).click();
  assert.equal(await email.inputValue(), person.email);
  const unknown = address("nobody");
  await email.fill(unknown);
  await send.click();
  await page.getByText(answer).waitFor();
  assert.deepEqual(await messagesTo(unknown, "password_recovery"), []);

  // The same browser, as when the email is opened on the device that asked: the application keeps its state there.
  const link = await openLink(page, "/reset-password", token);
  await review(page, "reset");
  const field = page.getByLabel("Nova senha");
  await field.fill("short");
  await field.press("Enter");
  await fieldError(page, "A senha precisa ter de 12 a 128 caracteres.").waitFor();
  assert.equal(await field.inputValue(), "");
  await field.fill(password);
  await field.press("Enter");
  await heading(page, "Senha alterada");
  await page.getByText("As outras sessões desta conta foram encerradas.").waitFor();
  await review(page, "reset-done");
  await link.forgotten();
  link.check();

  await signInThrough(page, () => page.getByRole("link", { name: "Continuar para entrar" }).click(),
    new RegExp(`^${appHome()}$`), { email: person.email, password });
  await page.locator("#entitlements").waitFor({ state: "attached" });
  await visit(page, `/reset-password?token=${token}`);
  await page.getByText("Este link não vale mais.").waitFor();
});

test("a password change ends another browser's session and keeps this one", async () => {
  const person = await createUser();
  const password = newSecret();
  secrets.push(password);
  const page = await browser();
  const other = await browser();
  await signInToAccount(page, person);
  await signInToAccount(other, person);

  const open = page.getByRole("button", { name: "Alterar senha" });
  await tabTo(page, open);
  await page.keyboard.press("Enter");
  const current = page.getByLabel("Senha atual");
  const next = page.getByLabel("Nova senha");
  await page.waitForFunction(() => document.activeElement?.id === "campo-currentPassword");
  await page.keyboard.type("not-the-password");
  await tabTo(page, next);
  await page.keyboard.type(password);
  await page.keyboard.press("Enter");
  await fieldError(page, "Senha atual incorreta.").waitFor();
  assert.deepEqual([await current.inputValue(), await next.inputValue()], ["", ""]);
  await review(page, "account-password-error");
  await current.fill(person.password);
  await next.fill(password);
  await next.press("Enter");
  await page.getByText("Senha alterada. As outras sessões foram encerradas.").waitFor();
  await review(page, "account-password-done");

  await visit(page, "/account");
  assert.equal(path(page), "/account", "this browser stays signed in");
  await visit(other, "/account");
  assert.equal(path(other), "/sso/sign-in", "the other one does not");

  await tabTo(page, page.getByRole("button", { name: "Sair" }));
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.pathname === "/sso/sign-in");
  await visit(page, "/account");
  assert.equal(path(page), "/sso/sign-in");
});

describe("second factor in Minha conta", () => {
  test("a member turns it on, renews the codes and removes it", async () => {
    const person = await createUser();
    const page = await browser();
    await signInToAccount(page, person);
    await page.getByText("Não configurado").waitFor();
    await tabTo(page, page.getByRole("link", { name: "Configurar segundo fator" }));
    await page.keyboard.press("Enter");
    await heading(page, "Configure o segundo fator");
    await page.getByText("Para entrar, além da senha").waitFor();
    await review(page, "account-setup");
    const { secret, recoveryCodes } = await setUpSecondFactor(page);
    secrets.push(secret, ...recoveryCodes);
    await page.waitForURL(`${origin}/account`);
    await page.getByText("Ativo. Ao entrar").waitFor();
    await review(page, "account-factor-on");

    // The next sign-in asks for a code.
    const again = await browser();
    await visit(again, "/account");
    await submitPassword(again, person);
    await enterSecondFactor(again, { secret });
    await again.waitForURL(`${origin}/account`);

    await page.getByRole("button", { name: "Remover segundo fator" }).click();
    const field = page.locator("input[name=password]");
    await field.fill("not-the-password");
    await page.getByLabel("Código de 6 números").fill("000000");
    await page.getByRole("button", { name: "Confirmar remoção" }).click();
    await fieldError(page, "Senha incorreta.").waitFor();
    await review(page, "account-factor-remove");
    await field.fill(person.password);
    await page.getByLabel("Código de 6 números").fill(await nextCode(secret));
    await page.getByRole("button", { name: "Confirmar remoção" }).click();
    await page.getByText("Segundo fator removido.").waitFor();
    await page.getByRole("link", { name: "Configurar segundo fator" }).waitFor();
    await review(page, "account-factor-removed");

    const last = await browser();
    await signInToAccount(last, person);
  });

  test("an administrator can change it there but not remove it", async () => {
    const person = await createUser("community_admin");
    const page = await browser();
    await signInToAccount(page, person);
    await page.getByRole("link", { name: "Configurar segundo fator" }).waitFor();
    const { secret } = await enableMfa(person.id);
    secrets.push(secret);
    const second = await browser();
    await visit(second, "/account");
    await submitPassword(second, person);
    await enterSecondFactor(second, { secret });
    await second.waitForURL(`${origin}/account`);
    await second.getByRole("button", { name: "Trocar aplicativo" }).waitFor();
    assert.equal(await second.getByRole("button", { name: "Remover segundo fator" }).count(), 0);
    await second.getByRole("link", { name: "Administrar a comunidade" }).waitFor();
    await review(second, "account-administrator");
    await visit(second, "/sso/mfa/setup?return_to=%2Faccount");
    assert.equal(path(second), "/account", "an active factor has no setup");
  });

  test("a member is still sent away from setup for any other destination", async () => {
    const person = await createUser();
    const page = await browser();
    await signInToAccount(page, person);
    await visit(page, "/sso/mfa/setup?return_to=%2Fadmin");
    assert.equal(path(page), "/admin");
  });
});

test("pages hydrate without rebuilding when code arrives late", async () => {
  const person = await verified();
  const inviter = await ownerId();
  const invited = await invite(address("late"));
  const unverified = await createUser();
  await withAccounts(({ accounts }) => accounts.sendVerification(inviter, unverified.id));
  await withAccounts(({ accounts }) => accounts.requestPasswordRecovery({ email: person.email }));
  let recovery = "";
  for (let waited = 0; !recovery && waited < 5000; waited += 100) {
    recovery = await latestToken(person.email, "password_recovery").catch(() => "");
    if (!recovery) await new Promise((done) => setTimeout(done, 100));
  }
  const paths = [
    `/invite?token=${invited.token}`, `/verify-email?token=${await latestToken(unverified.email, "email_verification")}`,
    `/reset-password?token=${recovery}`, "/invite", "/sso/recovery?return_to=%2Faccount", "/account",
  ];
  const page = await browser();
  await signInToAccount(page, person);
  // The sign-in page needs a visitor without the session notice.
  const visitor = await browser();
  let round = 0;
  for (const context of [page.context(), visitor.context()]) {
    await context.route(/_next\/static\/chunks\/.*(app_|ui-sdk).*\.js/, async (route) => {
      const sum = [...route.request().url()].reduce((total, letter) => total + letter.charCodeAt(0), 0);
      await new Promise((done) => setTimeout(done, ((sum + round * 2) % 7) * 100));
      await route.continue();
    });
  }
  const failures: string[] = [];
  const load = async (context: Page, target: string) => {
    const tab = await context.context().newPage();
    const label = target.replace(/token=\w+/, "token");
    const failed = (text: string) => { if (/hydrat|#418/i.test(text)) failures.push(`${label}, round ${round}: ${text.slice(0, 90)}`); };
    tab.on("pageerror", (error) => failed(error.message));
    tab.on("console", (message) => { if (message.type() === "error") failed(message.text()); });
    await visit(tab, target);
    await tab.close();
  };
  for (; round < 6; round++) {
    await Promise.all([...paths.map((target) => load(page, target)), load(visitor, "/sso/sign-in?return_to=%2Faccount")]);
  }
  assert.deepEqual(failures, []);
});

test("without email settings, sign-in works and the pages say who can help", async (t) => {
  const porto = await startPorto({ email: "unconfigured" });
  t.after(porto.stop);
  const env = porto.testEnvironment;
  const there = env.PORTO_TEST_ORIGIN;
  const owner = { email: env.PORTO_TEST_OWNER_EMAIL, password: env.PORTO_TEST_OWNER_PASSWORD };
  const page = await browser();
  await page.goto(`${there}/account`);
  await submitPassword(page, owner);
  await page.waitForURL(`${there}/account`);
  await page.getByText("O envio de e-mail não está disponível. Peça ajuda à administração da comunidade.").waitFor();
  assert.equal(await page.getByRole("button", { name: "Enviar link de confirmação" }).count(), 0);
  await review(page, "account-no-email");
  await page.goto(`${there}/sso/recovery?return_to=%2Faccount`);
  await page.getByText("A recuperação por e-mail não está disponível agora. Peça ajuda à administração da comunidade.").waitFor();
  assert.equal(await page.locator("input").count(), 0);
  await review(page, "recovery-no-email");
  await page.getByRole("link", { name: "Voltar para entrar" }).click();
  await page.getByRole("button", { name: "Entrar", exact: true }).waitFor();
});

test("the screens logged no secret and raised no error", async () => {
  assert.deepEqual(errors, []);
  const log = await serverLog();
  for (const [index, secret] of secrets.entries()) assert.ok(!log.includes(secret), `secret ${index} in the log`);
  assert.ok(log.includes("accounts.accept_invitation"), "the actions are traced");
});

test("the sign-in page opened on its own leads to the visitor's account", async () => {
  const page = await browser();
  await visit(page, "/sso/sign-in");
  await page.waitForURL(`${origin}/sso/sign-in?return_to=%2Faccount`);
  await page.getByText("Use sua conta do Porto para acessar sua conta.").waitFor();
  await page.getByLabel("Senha").waitFor();
  assert.equal(await page.getByRole("link", { name: /criar conta|cadastr/i }).count(), 0, "accounts come from invitations");
});
