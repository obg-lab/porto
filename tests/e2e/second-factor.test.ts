// Spec 009 "Browser flow" and Spec 008 direct sign-in in Chromium, through the real screens. Accounts are
// created with domain functions on the disposable database; where a second factor's setup is not what a test
// is about, it is turned on there too. Set PORTO_TEST_SHOTS to a directory to keep screenshots.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import axe from "axe-core";
import { eq } from "drizzle-orm";
import { createRemoteJWKSet } from "jose";
import type { Locator, Page } from "playwright";
import { createRelyingParty, relyingPartyServer } from "../../scripts/reference-relying-party.mjs";
import { openLocalDatabase } from "../../src/identity/database";
import { createFederation } from "../../src/identity/federation";
import { session as sessions } from "../../src/identity/federation-schema";
import { mfaChallenge, user } from "../../src/identity/schema";
import { createIdentity } from "../../src/identity/service";
import { createFactors } from "../../src/mfa/factors";
import { base32Decode, base32Encode, totp } from "../../src/mfa/totp";
import { setting } from "../functional/support";
import {
  enterSecondFactor, launchChromium, nextCode, setUpSecondFactor, signInToPanel, submitPassword,
} from "./support";
import { fromDevServer } from "./page-errors";

const origin = setting("PORTO_TEST_ORIGIN");
const shots = process.env.PORTO_TEST_SHOTS;
const tag = randomUUID().slice(0, 6);
const password = randomBytes(18).toString("base64url");
// Only rows and password hashes are written from here, so any key works for everything but second factors.
const config = { baseURL: origin, secret: setting("PORTO_TEST_AUTH_SECRET"), ttl: 900, logoutUrls: ["https://app.example.test/logout"] };

let db: Awaited<ReturnType<typeof openLocalDatabase>>;
let federation: ReturnType<typeof createFederation>;
let factors: ReturnType<typeof createFactors>;
let chromium: Awaited<ReturnType<typeof launchChromium>>;
let server: Awaited<ReturnType<typeof relyingPartyServer>>;
let app: ReturnType<typeof server.add>;
let ownerId: string;
const secrets: string[] = []; // Everything that must never reach the log or an address.
const addresses: string[] = [];
const errors: string[] = [];

type Account = { id: string; email: string; password: string; secret?: string; recoveryCodes?: string[] };

async function account(group: "community_admin" | "member" = "community_admin"): Promise<Account> {
  const email = `second-factor-${tag}-${randomBytes(3).toString("hex")}@example.test`;
  const created = await createIdentity(db, config).create(ownerId, { name: `Rafa ${tag}`, email, password, group });
  return { id: created.id, email, password };
}

/** An account whose second factor was turned on without the screens. */
async function enrolled(group?: "community_admin" | "member") {
  const person = await account(group);
  const { secret, recoveryCodes } = await factors.enroll(person.id);
  secrets.push(base32Encode(secret), ...recoveryCodes);
  return { ...person, secret: base32Encode(secret), recoveryCodes };
}

async function browser(width = 360) {
  const { page } = await chromium.session();
  await page.setViewportSize({ width, height: 800 });
  page.on("request", (request) => addresses.push(request.url()));
  page.on("pageerror", (error) => {
    if (!fromDevServer(error.message)) errors.push(`${new URL(page.url()).pathname}: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(message.text())) {
      errors.push(`${new URL(page.url()).pathname}: ${message.text().slice(0, 2000)}`);
    }
  });
  return page;
}

async function accessible(page: Page, state: string) {
  await page.addScriptTag({ content: axe.source });
  const violations = await page.evaluate(async () => {
    const { violations } = await (window as unknown as { axe: typeof axe }).axe.run(document.querySelector("main")!, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
    });
    return violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
  assert.deepEqual(violations, [], state);
}

/** Checks the screen at 360 px, and saves it at the three reviewed widths. */
async function reviewed(page: Page, state: string) {
  const before = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 800 });
  const [content, window] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(content <= window, `${state}: ${content} px of content in ${window} px`);
  await accessible(page, state);
  for (const width of shots ? [360, 768, 1440] : []) {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
    await page.screenshot({
      path: join(shots!, `${state}-${width}.png`), fullPage: true, caret: "initial", style: "nextjs-portal{display:none}",
    });
  }
  await page.setViewportSize(before);
}

async function tabTo(page: Page, target: Locator) {
  await target.waitFor();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail("The control cannot be reached with Tab.");
}

async function visit(page: Page, path: string) {
  const response = await page.goto(`${origin}${path}`);
  await page.waitForLoadState("networkidle");
  return response!;
}

const path = (page: Page) => new URL(page.url()).pathname;
const heading = (page: Page, name: string) => page.getByRole("heading", { name }).waitFor();
// Collapsed behind "Menu" at 360 px, so it is matched by name rather than by role.
const panel = (page: Page) => page.locator("nav[aria-label=Administração]");
// The message under a field; ui-sdk also announces it elsewhere.
const fieldError = (page: Page, text: string | RegExp) => page.locator("[data-slot=field-error]").filter({ hasText: text });
async function wrongCode(secret: string) {
  const accepted = await Promise.all([-1, 0, 1, 2].map((step) => totp(base32Decode(secret), Date.now() + step * 30_000)));
  return ["000000", "111111", "222222", "333333", "444444"].find((value) => !accepted.includes(value))!;
}

before(async () => {
  db = await openLocalDatabase(setting("PORTO_TEST_DATABASE_URL"));
  federation = createFederation(db, config);
  factors = createFactors(db, config.secret);
  ownerId = (await db.select({ id: user.id }).from(user).where(eq(user.email, setting("PORTO_TEST_OWNER_EMAIL"))).get())!.id;
  // Its own port: the logout address is only registered, and no sign-out is tested here.
  server = await relyingPartyServer({
    key: readFileSync(setting("PORTO_TEST_TLS_KEY")), cert: readFileSync(setting("PORTO_TEST_TLS_CERT")),
  });
  app = server.add("second-factor");
  const client = await federation.register(ownerId, {
    name: `Fórum ${tag}`, redirectUris: [app.redirectUri], allowedScopes: ["openid"],
    backchannelLogoutUri: "https://app.example.test/logout", postLogoutRedirectUris: [],
  }) as { client_id: string; client_secret: string };
  const metadata = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
  Object.assign(app, { issuer: origin, metadata, keys, clientId: client.client_id, clientSecret: client.client_secret });
  app.party = createRelyingParty({ issuer: origin, clientId: client.client_id, keys });
  chromium = await launchChromium();
});

after(async () => {
  await chromium?.close();
  server?.close();
  db?.$client.close();
});

let administrator: Account;

test("an administrator's first visit leads to sign-in, setup, recovery codes and the panel, by keyboard", async () => {
  administrator = await account();
  const page = await browser();
  await visit(page, "/admin");
  assert.equal(path(page), "/sso/sign-in");
  await page.getByText("Use sua conta do Porto para acessar a administração.").waitFor();
  const signIn = await visit(page, "/sso/sign-in?return_to=%2Fadmin");
  assert.match(signIn.headers()["cache-control"], /no-store/);
  await reviewed(page, "sign-in-direct");
  await tabTo(page, page.getByLabel("E-mail"));
  await page.keyboard.type(administrator.email);
  await page.keyboard.press("Tab");
  await page.keyboard.type(password);
  await page.keyboard.press("Enter");

  await heading(page, "Configure o segundo fator");
  assert.equal(path(page), "/sso/mfa/setup");
  const setup = await visit(page, "/sso/mfa/setup?return_to=%2Fadmin");
  assert.match(setup.headers()["cache-control"], /no-store/);
  const shown = await page.locator("[translate=no]").innerText();
  assert.match(shown, /^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/, "the key is grouped");
  const secret = shown.replace(/\s/g, "");
  secrets.push(secret);
  await page.getByRole("img", { name: "QR code para o aplicativo autenticador" }).locator("svg").waitFor();
  await reviewed(page, "setup");
  await page.reload();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("[translate=no]").innerText(), shown, "reloading keeps the scanned key");

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await tabTo(page, page.getByRole("button", { name: "Copiar chave" }));
  await page.keyboard.press("Enter");
  await page.getByText("Copiado.").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), secret);

  const field = page.getByLabel("Código de 6 números");
  await tabTo(page, field);
  await page.keyboard.type(await wrongCode(secret));
  await page.keyboard.press("Enter");
  await fieldError(page, /Código incorreto/).waitFor();
  assert.equal(await field.getAttribute("aria-invalid"), "true");
  await reviewed(page, "setup-wrong-code");
  await field.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(await nextCode(secret));
  await page.keyboard.press("Enter");

  await heading(page, "Guarde seus códigos de recuperação");
  const codes = await page.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem").allInnerTexts();
  assert.equal(codes.length, 10);
  secrets.push(...codes);
  await reviewed(page, "setup-recovery-codes");
  await tabTo(page, page.getByRole("button", { name: "Copiar códigos" }));
  await page.keyboard.press("Enter");
  await page.getByText("Copiado.").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), codes.join("\n"));
  await tabTo(page, page.getByRole("button", { name: "Baixar arquivo" }));
  const [download] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  assert.equal(download.suggestedFilename(), "porto-codigos-de-recuperacao.txt");
  const file = await readFile(await download.path(), "utf8");
  assert.ok(codes.every((code) => file.includes(code)));
  await download.delete();

  const proceed = page.getByRole("button", { name: "Continuar" });
  await tabTo(page, proceed);
  await page.keyboard.press("Enter");
  await page.getByText("Confirme que guardou os códigos para continuar.").waitFor();
  assert.equal(path(page), "/sso/mfa/setup", "cannot continue without confirming");
  await page.keyboard.press("Space"); // Focus moved to the confirmation.
  await tabTo(page, proceed);
  await page.keyboard.press("Enter");
  await page.waitForURL(`${origin}/admin`);
  await heading(page, "Visão geral");

  await page.goBack();
  await page.waitForLoadState("networkidle");
  assert.ok(!(await page.content()).includes(codes[0]), "going back does not show the codes");
  await visit(page, "/sso/mfa/setup?return_to=%2Fadmin");
  assert.equal(path(page), "/admin", "after confirming there is no setup to reload");
  assert.ok(!(await page.content()).includes(codes[0]));
  Object.assign(administrator, { secret, recoveryCodes: codes });
});

test("the next sign-in needs a code and creates no session before it", async () => {
  const page = await browser();
  await visit(page, "/admin");
  await submitPassword(page, administrator);
  await heading(page, "Confirme sua identidade");
  await page.getByText("Para acessar a administração,").waitFor();
  const field = page.getByLabel("Código de 6 números");
  assert.deepEqual([await field.getAttribute("inputmode"), await field.getAttribute("autocomplete")], ["numeric", "one-time-code"]);
  assert.match((await visit(page, "/sso/second-factor")).headers()["cache-control"], /no-store/);
  await reviewed(page, "second-factor");
  await visit(page, "/admin");
  assert.equal(path(page), "/sso/sign-in", "the password alone opens nothing");
  await visit(page, "/sso/second-factor");

  await tabTo(page, field);
  await page.keyboard.type(await wrongCode(administrator.secret!));
  await page.keyboard.press("Enter");
  await fieldError(page, /Código incorreto ou já usado/).waitFor();
  await reviewed(page, "second-factor-wrong-code");
  // A pasted code, with the space authenticator apps show.
  const code = await nextCode(administrator.secret!);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  await page.evaluate((text) => navigator.clipboard.writeText(text), `${code.slice(0, 3)} ${code.slice(3)}`);
  await field.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Control+V");
  await page.keyboard.press("Enter");
  await page.waitForURL(`${origin}/admin`);
  await panel(page).waitFor({ state: "attached" });
});

test("a recovery code works once", async () => {
  const code = administrator.recoveryCodes![0];
  const first = await browser();
  await visit(first, "/admin");
  await submitPassword(first, administrator);
  await heading(first, "Confirme sua identidade");
  await first.waitForLoadState("networkidle");
  await tabTo(first, first.getByRole("button", { name: "Usar código de recuperação" }));
  await first.keyboard.press("Enter");
  await first.getByLabel("Código de recuperação").and(first.locator(":focus")).waitFor();
  await reviewed(first, "second-factor-recovery");
  await first.keyboard.type(code);
  await first.keyboard.press("Enter");
  await first.waitForURL(`${origin}/admin`);

  const second = await browser();
  await visit(second, "/admin");
  await submitPassword(second, administrator);
  await enterSecondFactor(second, { recoveryCode: code });
  await fieldError(second, "Código de recuperação incorreto ou já usado.").waitFor();
  await second.getByRole("button", { name: "Usar o código do aplicativo autenticador" }).click();
  await second.getByLabel("Código de 6 números").waitFor();
  // The field's own error: ui-sdk also keeps the last one in a hidden region for screen readers.
  assert.equal(await fieldError(second, "incorreto ou já usado").count(), 0);
});

test("too many wrong codes ask for the password again, then block for a while", async () => {
  const person = await enrolled();
  const page = await browser();
  async function wrong() {
    const field = page.getByLabel("Código de 6 números");
    await field.fill(await wrongCode(person.secret));
    const answered = page.waitForResponse((response) => response.request().method() === "POST");
    await page.getByRole("button", { name: "Confirmar" }).click();
    await answered;
    await page.getByRole("button", { name: "Confirmando…" }).waitFor({ state: "detached" });
  }
  async function begin() {
    await visit(page, "/admin");
    await submitPassword(page, person);
    await heading(page, "Confirme sua identidade");
    await page.waitForLoadState("networkidle");
  }

  await begin();
  for (let count = 0; count < 5; count++) await wrong();
  await page.getByText("Foram muitos códigos incorretos.").waitFor();
  assert.equal(await page.getByText("digite o código").count(), 0, "no request for a code that cannot be given");
  await reviewed(page, "second-factor-restart");
  await page.getByRole("link", { name: "Entrar novamente" }).click();
  await page.waitForURL(/\/sso\/sign-in\?return_to=%2Fadmin$/);

  await begin();
  for (let count = 0; count < 5; count++) await wrong();
  await begin();
  await wrong();
  await page.getByText("Muitas tentativas. Aguarde 15 minutos antes de tentar novamente.").waitFor();
  await reviewed(page, "second-factor-locked");

  const late = await enrolled();
  await visit(page, "/admin");
  await submitPassword(page, late);
  await heading(page, "Confirme sua identidade");
  await page.waitForLoadState("networkidle");
  await db.update(mfaChallenge).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(mfaChallenge.userId, late.id));
  await enterSecondFactor(page, { secret: late.secret });
  await page.getByText("O tempo para confirmar o código acabou.").waitFor();

  const stranger = await browser();
  await visit(stranger, "/sso/second-factor");
  await heading(stranger, "Nenhum login em andamento");
  await reviewed(stranger, "second-factor-none");
});

test("an expired panel session is explained, and a session without the second factor does not loop", async () => {
  const person = await enrolled();
  const page = await browser();
  await signInToPanel(page, origin, person);

  await db.update(sessions).set({ mfaVerifiedAt: null }).where(eq(sessions.userId, person.id));
  await visit(page, "/admin/members");
  await page.getByText("Para continuar, entre novamente e confirme o segundo fator.").waitFor();
  await reviewed(page, "sign-in-second-factor-needed");
  await submitPassword(page, person);
  await enterSecondFactor(page, { secret: person.secret });
  await page.waitForURL(`${origin}/admin/members`);

  await db.update(sessions).set({ createdAt: new Date(Date.now() - 13 * 3_600_000) }).where(eq(sessions.userId, person.id));
  await visit(page, "/admin/members");
  await page.getByText("Sua sessão expirou. Entre novamente para continuar.").waitFor();
  await reviewed(page, "sign-in-expired");
});

test("a sign-in started by an application completes the second factor and returns to it", async () => {
  const person = await enrolled();
  const page = await browser();
  const home = `${app.origin}/${app.name}/`;
  await page.goto(home);
  await page.getByRole("link", { name: "Entrar" }).click();
  await page.getByText(`Fórum ${tag}`).waitFor();
  assert.equal(await page.locator("input[name=return_to]").count(), 0, "the application-started mode");
  await submitPassword(page, person);
  await page.getByText(`Para acessar Fórum ${tag},`).waitFor();
  await reviewed(page, "second-factor-application");
  await enterSecondFactor(page, { secret: person.secret });
  await page.waitForURL(home);
  await page.locator("#entitlements").waitFor();
});

test("an administrator without a second factor reaches an application but not the panel", async () => {
  const person = await account();
  const page = await browser();
  const home = `${app.origin}/${app.name}/`;
  await page.goto(home);
  await page.getByRole("link", { name: "Entrar" }).click();
  await submitPassword(page, person);
  await page.waitForURL(home);
  await page.locator("#entitlements").waitFor();

  await visit(page, "/admin/members");
  assert.equal(path(page), "/sso/mfa/setup");
  assert.equal(await panel(page).count(), 0);
  // The destination cannot leave Porto, and an unknown one falls back to the panel.
  await visit(page, "/sso/mfa/setup?return_to=https%3A%2F%2Fevil.example.test%2F");
  const factor = await setUpSecondFactor(page);
  secrets.push(factor.secret, ...factor.recoveryCodes);
  await page.waitForURL(`${origin}/admin`);
});

test("a destination outside Porto is never offered, and a member gets no setup", async () => {
  const page = await browser();
  for (const destination of ["https://evil.example.test/", "//evil.example.test", "/admin/../api", "/sso/sign-in", "/admin\\..\\"]) {
    await visit(page, `/sso/sign-in?return_to=${encodeURIComponent(destination)}`);
    await page.getByText("Para entrar, abra o aplicativo").waitFor();
    assert.equal(await page.locator("form").count(), 0, destination);
  }
  await visit(page, "/sso/mfa/setup?return_to=%2Fadmin");
  assert.equal(path(page), "/sso/sign-in");

  const member = await account("member");
  await submitPassword(page, member);
  await heading(page, "Você não tem acesso à administração");
  await visit(page, "/sso/mfa/setup?return_to=%2Fadmin");
  assert.equal(path(page), "/admin");
  assert.equal(await page.locator("[translate=no]").count(), 0);
});

test("a request that can no longer be honoured ends on a plain page that repeats nothing", async () => {
  const other = await federation.register(ownerId, {
    name: `Desativado ${tag}`, redirectUris: [app.redirectUri], allowedScopes: ["openid"],
    backchannelLogoutUri: "https://app.example.test/logout", postLogoutRedirectUris: [],
  }) as { client_id: string };
  const page = await browser();
  const query = new URLSearchParams({
    client_id: other.client_id, redirect_uri: app.redirectUri, response_type: "code", scope: "openid", state: "state",
    nonce: "nonce", code_challenge: "a".repeat(43), code_challenge_method: "S256",
  });
  await visit(page, `/oauth/authorize?${query}`);
  await page.getByText(`Desativado ${tag}`).waitFor();
  await federation.clients.edit(ownerId, other.client_id, { enabled: false });
  const member = await account("member");
  await submitPassword(page, member);
  await heading(page, "Não foi possível entrar no aplicativo");
  assert.equal(path(page), "/oauth/error");

  await visit(page, "/oauth/error?error=marcador-refletido&error_description=outro-marcador");
  assert.ok(!(await page.locator("main").innerText()).includes("marcador"));
  await reviewed(page, "oauth-error");
});

test("an administrator replaces the second factor and creates new recovery codes, by keyboard", async () => {
  const person = await enrolled();
  const page = await browser(1280);
  await signInToPanel(page, origin, person);
  await tabTo(page, page.getByRole("link", { name: "Segurança da conta" }));
  await page.keyboard.press("Enter");
  await heading(page, "Segurança da conta");
  await page.getByText("Restam 10 códigos de recuperação.").waitFor();
  await reviewed(page, "security");
  assert.match((await visit(page, "/admin/security")).headers()["cache-control"], /no-store/);

  const open = page.getByRole("button", { name: "Trocar aplicativo" });
  await tabTo(page, open);
  await page.keyboard.press("Enter");
  await page.getByLabel("Senha", { exact: true }).and(page.locator(":focus")).waitFor();
  await page.getByRole("button", { name: "Cancelar" }).click();
  await open.and(page.locator(":focus")).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("not-the-password");
  await tabTo(page, page.getByLabel("Código de 6 números"));
  await page.keyboard.type(await nextCode(person.secret));
  await page.keyboard.press("Enter");
  await fieldError(page, "Senha incorreta.").waitFor();
  await reviewed(page, "security-wrong-password");
  const passwordField = page.getByLabel("Senha", { exact: true });
  await passwordField.and(page.locator(":focus")).waitFor();
  assert.equal(await passwordField.inputValue(), "not-the-password", "typed values are kept");
  await page.keyboard.press("Control+A");
  await page.keyboard.type(password);
  await tabTo(page, page.getByLabel("Código de 6 números"));
  await page.keyboard.press("Control+A");
  await page.keyboard.type(await nextCode(person.secret));
  await page.keyboard.press("Enter");

  await page.getByRole("img", { name: "QR code para o aplicativo autenticador" }).waitFor();
  const next = (await page.locator("[translate=no]").innerText()).replace(/\s/g, "");
  assert.notEqual(next, person.secret);
  secrets.push(next);
  await reviewed(page, "security-replace");
  await tabTo(page, page.getByLabel("Código de 6 números"));
  await page.keyboard.type(await nextCode(next));
  await page.keyboard.press("Enter");
  await heading(page, "Guarde seus códigos de recuperação");
  const replaced = await page.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem").allInnerTexts();
  secrets.push(...replaced);
  await tabTo(page, page.getByLabel("Guardei os códigos em um lugar seguro"));
  await page.keyboard.press("Space");
  await tabTo(page, page.getByRole("button", { name: "Concluir" }));
  await page.keyboard.press("Enter");
  await page.getByText("Aplicativo autenticador trocado.").waitFor();
  assert.ok(!(await page.content()).includes(replaced[0]), "the codes are gone");

  await tabTo(page, page.getByRole("button", { name: "Gerar novos códigos" }));
  await page.keyboard.press("Enter");
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Usar código de recuperação" }).click();
  await page.getByLabel("Código de recuperação").fill(replaced[0]);
  await page.getByRole("button", { name: "Gerar códigos", exact: true }).click();
  await heading(page, "Guarde seus códigos de recuperação");
  const fresh = await page.getByRole("list", { name: "Códigos de recuperação" }).getByRole("listitem").allInnerTexts();
  secrets.push(...fresh);
  assert.equal(fresh.filter((code) => replaced.includes(code)).length, 0);
  await reviewed(page, "security-recovery-codes");
  await page.getByLabel("Guardei os códigos em um lugar seguro").check();
  await page.getByRole("button", { name: "Concluir" }).click();
  await page.getByText("Novos códigos de recuperação ativos.").waitFor();

  // The old application's codes and the cancelled recovery codes no longer work.
  const other = await browser();
  await visit(other, "/admin");
  await submitPassword(other, person);
  await enterSecondFactor(other, { recoveryCode: replaced[1] });
  await fieldError(other, "Código de recuperação incorreto ou já usado.").waitFor();
  await other.getByRole("button", { name: "Usar o código do aplicativo autenticador" }).click();
  await other.getByLabel("Código de 6 números").fill(await totp(base32Decode(person.secret)));
  await other.getByRole("button", { name: "Confirmar" }).click();
  await fieldError(other, "Código incorreto ou já usado.").waitFor();

  // A member who reaches the address is refused.
  const member = await browser();
  await visit(member, "/admin/security");
  await submitPassword(member, await account("member"));
  await heading(member, "Você não tem acesso à administração");
});

test("no secret or recovery code reaches an address or the log, and no page reported an error", async () => {
  assert.ok(secrets.length > 20);
  const log = await readFile(setting("PORTO_TEST_LOG_FILE"), "utf8");
  const where = (text: string) => secrets.filter((secret) => text.includes(secret)).length;
  assert.equal(where(log), 0, "in the log");
  assert.equal(where(addresses.map(decodeURIComponent).join("\n")), 0, "in an address");
  const hosts = new Set(addresses.map((address) => new URL(address)).filter((url) => url.protocol.startsWith("http")).map((url) => url.hostname));
  assert.deepEqual([...hosts], ["127.0.0.1"], "no third-party request");
  assert.deepEqual(errors, []);
});
