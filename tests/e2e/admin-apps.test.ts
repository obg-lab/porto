// The panel's Aplicativos screens (Spec 008, delivery 3) in Chromium against a running Porto, with the
// reference OpenID Connect client as the application. Set PORTO_TEST_SHOTS to a directory to keep screenshots.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { createRemoteJWKSet } from "jose";
import type { BrowserContext, Locator, Page } from "playwright";
import { createRelyingParty, relyingPartyServer } from "../../scripts/reference-relying-party.mjs";
import { session as sessions } from "../../src/identity/federation-schema";
import { accessible, capture, type Harness, noSidewaysScroll, panelHarness, tabTo } from "./admin-support";

const callback = "https://app.example.test/callback";
const allowedLogout = "https://app.example.test/logout";
const setting = (name: `PORTO_TEST_${string}`) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run the end-to-end tests with pnpm test:e2e.`);
  return value;
};
let h: Harness;
let party: Awaited<ReturnType<typeof relyingPartyServer>>;
let forum: ReturnType<Awaited<ReturnType<typeof relyingPartyServer>>["add"]>;
let lab: { id: string; name: string; key: string };
const people = {} as Record<"owner" | "admin" | "ana" | "caio", { id: string; name: string; email: string }>;
const pages = {} as Record<"owner" | "admin" | "member", Page>;
// The application under test. Its name carries the run's tag, so other files' clients do not interfere.
let appName = "";
let appPath = "";
let secret = "";

async function press(page: Page, target: Locator, key = "Enter") {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

const bodyText = (page: Page) => page.locator("body").innerText();
const focused = (page: Page, text: string) =>
  page.waitForFunction((expected) => document.activeElement?.textContent?.trim() === expected, text);

/** The secret is nowhere a later visit could find it: not in the document, not in what the server renders. */
async function assertSecretGone(page: Page, context: string) {
  assert.ok(!(await page.content()).includes(secret), `${context}: the secret is in the document`);
  assert.ok(!page.url().includes(secret), `${context}: the secret is in the address`);
  const rendered = await (await page.context().request.get(`${h.origin}${appPath}`)).text();
  assert.ok(rendered.includes("ID e segredo"), "the application page rendered");
  assert.ok(!rendered.includes(secret), `${context}: the secret is in the server's HTML`);
}

/** A member in a new browser signs in to the reference application and lands wherever that ends. */
async function trySignIn() {
  const { page } = await h.chromium.session();
  await page.goto(`${forum.origin}/${forum.name}/`);
  await page.getByRole("link", { name: "Entrar" }).click();
  await page.waitForLoadState("networkidle");
  if (new URL(page.url()).pathname === "/sso/sign-in" && await page.locator("input[name=email]").count()) {
    await page.locator("input[name=email]").fill(people.ana.email);
    await page.locator("input[name=password]").fill(h.password);
    await page.locator("button[type=submit]").click();
    await page.waitForURL((url) => url.pathname !== "/sso/sign-in");
    await page.waitForLoadState("networkidle");
  }
  const entitlements = page.locator("#entitlements");
  const result = await entitlements.count()
    ? { signedIn: true as const, entitlements: JSON.parse(await entitlements.innerText()) as string[] }
    : { signedIn: false as const, reason: await bodyText(page) };
  await page.context().close();
  return result;
}

before(async () => {
  h = await panelHarness(process.env);
  appName = h.name("Fórum Discourse");
  people.owner = await h.person("Marina Prado", "owner");
  people.admin = await h.person("Rafa Reis", "community_admin");
  people.ana = await h.person("Ana Lima", "member");
  people.caio = await h.person("Caio Nunes", "member");
  lab = await h.access.createResource(h.seeded, { key: `lab-${h.tag}`, name: h.name("Laboratório de Git"), type: "application" });
  await h.access.createGrant(h.seeded, { resourceId: lab.id, userId: people.ana.id });
  pages.owner = await h.signedIn(people.owner, { secondFactor: true });
  pages.admin = await h.signedIn(people.admin, { secondFactor: true });
  pages.member = await h.signedIn(people.caio);
  // The client that started those sign-ins goes away, so that a run of this file alone starts with an empty list.
  // Only that one: other test files register theirs in the same database while this one runs.
  for (const client of (await h.federation.clients.list(h.seeded)).clients) {
    if (client.name === h.name("Fórum de teste")) await h.federation.clients.remove(h.seeded, client.client_id);
  }
  party = await relyingPartyServer({
    key: readFileSync(setting("PORTO_TEST_TLS_KEY")), cert: readFileSync(setting("PORTO_TEST_TLS_CERT")),
  });
  forum = party.add("forum", "ok", { scope: "openid profile entitlements" });
}, { timeout: 240_000 });

after(async () => {
  party?.close();
  await h?.close();
});

test("an owner registers an application with only a keyboard, and sees its secret once", async (t) => {
  const page = pages.owner;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: h.origin });
  const none = async () => (await h.federation.clients.list(h.seeded)).clients.length === 0;
  const emptyBefore = await none();
  await h.visit(page, "/admin/apps");
  if (emptyBefore && await none()) {
    await page.getByText("Nenhum aplicativo conectado.").waitFor();
    await accessible(page, "no applications");
    await capture(page, "apps-empty");
  } else {
    t.diagnostic("Empty state not checked: other test files had already registered applications.");
  }

  await press(page, page.getByRole("link", { name: "Registrar aplicativo", exact: true }));
  await page.getByRole("heading", { level: 1, name: "Registrar aplicativo" }).waitFor();
  await page.waitForLoadState("networkidle");
  const submit = page.getByRole("button", { name: "Registrar aplicativo" });
  const logoutField = page.getByLabel("Endereço que recebe o aviso de saída");
  await accessible(page, "new application");
  await tabTo(page, page.getByLabel("Nome", { exact: true }));
  await page.keyboard.type(appName);
  await tabTo(page, page.getByLabel("Endereços de retorno", { exact: true }));
  await page.keyboard.type(forum.redirectUri);
  await tabTo(page, logoutField);
  await page.keyboard.type("https://evil.example.test/logout");
  await press(page, submit);
  await page.locator("[data-slot=field-error]", { hasText: "não foi permitido" }).waitFor();
  assert.equal(await page.getByLabel("Nome", { exact: true }).inputValue(), appName, "typed values are kept");
  await page.waitForFunction(() => document.activeElement?.getAttribute("type") === "url"); // The invalid field.
  assert.match(await bodyText(page), new RegExp(`Permitidos por quem opera a instalação:\\s+${allowedLogout}`));
  await accessible(page, "invalid application");
  await capture(page, "app-invalid");

  await page.keyboard.press("Control+a");
  await page.keyboard.type(allowedLogout);
  await press(page, page.getByRole("checkbox", { name: lab.name }), "Space");
  assert.equal(await page.getByRole("checkbox", { name: "Acesso aos recursos vinculados" }).isChecked(), true,
    "linking a resource allows the claim");
  await press(page, page.getByRole("checkbox", { name: "Nome da pessoa" }), "Space");
  await page.getByText(`Este aplicativo recebe: identificador da conta, identificador da sessão, nome e acesso a ${lab.name}.`).waitFor();
  await page.getByText("Quem decide se abre o conteúdo é o aplicativo.").waitFor();
  await press(page, submit);

  await page.getByRole("heading", { name: "Guarde o segredo agora" }).waitFor();
  await focused(page, "Guarde o segredo agora");
  await page.getByText("não pode ser mostrado de novo").waitFor();
  const panel = page.getByRole("region", { name: "Guarde o segredo agora" });
  const [clientId, shown] = await panel.locator("code").allInnerTexts();
  secret = shown;
  assert.match(secret, /^[\w-]{43}$/);
  appPath = `/admin/apps/${clientId}`;
  await press(page, page.getByRole("button", { name: "Copiar segredo" }));
  await page.getByText("Copiado.").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), secret);
  assert.ok(!page.url().includes(secret));
  await accessible(page, "secret shown once");
  // A screenshot is a file: the secret is covered before one is taken.
  await panel.locator("code").nth(1).evaluate((element) => { element.textContent = "•".repeat(43); });
  await capture(page, "app-secret");

  // Leave without dismissing it, then go back.
  await press(page, page.getByRole("link", { name: "Abrir o aplicativo" }));
  await page.getByRole("heading", { level: 1, name: appName }).waitFor();
  await assertSecretGone(page, "after opening the application");
  await page.goBack();
  await page.waitForLoadState("networkidle");
  assert.equal(new URL(page.url()).pathname, "/admin/apps/new");
  await assertSecretGone(page, "after going back");
  await page.reload();
  await page.waitForLoadState("networkidle");
  await assertSecretGone(page, "after reloading");
  assert.ok(!readFileSync(setting("PORTO_TEST_LOG_FILE"), "utf8").includes(secret), "the secret is in the server log");

  // What an operator would configure in the application.
  const metadata = await (await fetch(`${h.origin}/.well-known/openid-configuration`)).json();
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
  Object.assign(forum, { issuer: h.origin, metadata, keys, clientId, clientSecret: secret, requiredEntitlement: lab.key });
  forum.party = createRelyingParty({ issuer: h.origin, clientId, keys });
  assert.deepEqual(await trySignIn(), { signedIn: true, entitlements: [lab.key] });

  await h.visit(page, "/admin/apps");
  const row = page.getByRole("row").filter({ hasText: appName });
  assert.match(await row.innerText(), new RegExp(`Ativo[\\s\\S]*${lab.name}`));
  assert.match(await row.locator("time").getAttribute("datetime") ?? "", /^\d{4}-/, "the last sign-in is listed");
  await accessible(page, "list");
  await capture(page, "apps");
  await h.visit(page, appPath);
  await accessible(page, "application");
  await capture(page, "app-detail");
});

test("replacing the secret is explained first, stops the old one, and shows the new one once", async () => {
  const page = pages.owner;
  const old = secret;
  await h.visit(page, appPath);
  const replace = page.getByRole("button", { name: "Trocar segredo" });
  await press(page, replace);
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("deixa de conseguir entrar pessoas").waitFor();
  await accessible(page, "replace dialog");
  await capture(page, "app-replace-dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await focused(page, "Trocar segredo");
  await page.keyboard.press("Enter");
  await press(page, dialog.getByRole("button", { name: "Trocar segredo" }));
  await page.getByRole("heading", { name: "Guarde o segredo agora" }).waitFor();
  secret = (await page.getByRole("region", { name: "Guarde o segredo agora" }).locator("code").allInnerTexts())[1];
  assert.notEqual(secret, old);

  const refused = await trySignIn();
  assert.equal(refused.signedIn, false);
  assert.match(refused.signedIn ? "" : refused.reason, /Falha na troca do código \(HTTP 401\)/);
  Object.assign(forum, { clientSecret: secret });
  assert.equal((await trySignIn()).signedIn, true);

  // Leaving the site with the secret on screen must not let "back" bring it back.
  await page.route("https://elsewhere.example.test/**", (route) => route.fulfill({ body: "fora" }));
  await page.goto("https://elsewhere.example.test/");
  await page.goBack();
  await page.waitForLoadState("networkidle");
  await page.getByRole("heading", { name: "ID e segredo" }).waitFor();
  await assertSecretGone(page, "after leaving the site and going back");
  await page.getByRole("link", { name: "Voltar para aplicativos" }).click();
  await page.getByRole("heading", { level: 1, name: "Aplicativos" }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { level: 1, name: appName }).waitFor();
  await assertSecretGone(page, "after navigating within the panel");
  await page.reload();
  await assertSecretGone(page, "after reloading");
});

test("an edit keeps what was typed, explains a newer change, and shows who loses a resource", async () => {
  const page = pages.owner;
  await h.visit(page, appPath);
  const save = page.getByRole("button", { name: "Salvar alterações" });
  await page.getByLabel("Endereços de retorno", { exact: true }).fill("http://example.test/inseguro");
  await save.click();
  await page.locator("[data-slot=field-error]", { hasText: "A linha 1" }).waitFor();
  await page.getByLabel("Endereços de retorno", { exact: true }).fill(forum.redirectUri);

  const clientId = appPath.split("/").at(-1)!;
  await h.federation.clients.edit(h.seeded, clientId, { name: h.name("Fórum renomeado") });
  await save.click();
  await page.getByText("foi alterado depois que você abriu a página").waitFor();
  await accessible(page, "edit conflict");
  await capture(page, "app-conflict");
  await page.getByRole("button", { name: "Recarregar" }).click();
  await page.getByRole("heading", { level: 1, name: h.name("Fórum renomeado") }).waitFor();
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Nome", { exact: true }).fill(appName);
  await save.click();
  await page.getByText("Alterações salvas.").waitFor();
  await page.getByRole("heading", { level: 1, name: appName }).waitFor();

  await press(page, page.getByRole("checkbox", { name: lab.name }), "Space");
  await press(page, page.getByRole("button", { name: "Revisar impacto" }));
  const review = page.getByRole("region", { name: "Revisar impacto" });
  await review.getByText("1 pessoa perde acesso neste aplicativo").waitFor();
  assert.match(await review.innerText(), new RegExp(people.ana.name));
  assert.equal((await h.federation.clients.get(h.seeded, clientId)).accessResourceIds.length, 1, "nothing saved yet");
  await accessible(page, "unlink review");
  await capture(page, "app-unlink-review");
  await press(page, review.getByRole("button", { name: `Salvar e retirar de ${people.ana.name}` }));
  await page.getByText("Alterações salvas.").waitFor();
  assert.deepEqual(await trySignIn(), { signedIn: true, entitlements: [] });
});

test("disabling stops sign-ins until the application is enabled again", async () => {
  const page = pages.owner;
  await h.visit(page, appPath);
  await press(page, page.getByRole("button", { name: "Desativar aplicativo" }));
  const dialog = page.getByRole("alertdialog");
  await accessible(page, "disable dialog");
  await press(page, dialog.getByRole("button", { name: "Desativar", exact: true }));
  await page.getByText("Aplicativo desativado.").waitFor();
  assert.equal((await trySignIn()).signedIn, false);
  await accessible(page, "disabled application");
  await capture(page, "app-disabled");
  await press(page, page.getByRole("button", { name: "Reativar aplicativo" }));
  await page.getByText("Aplicativo reativado.").waitFor();
  assert.equal((await trySignIn()).signedIn, true);
});

test("a community_admin sees no owner data", async () => {
  const page = pages.admin;
  const clientId = appPath.split("/").at(-1)!;
  // Only an owner's sign-in, on an application of its own, and a resource the owner holds.
  const owned = (await h.federation.register(h.seeded, {
    name: h.name("Só do proprietário"), redirectUris: [forum.redirectUri], allowedScopes: ["openid", "entitlements"],
    backchannelLogoutUri: allowedLogout, postLogoutRedirectUris: [], accessResourceIds: [lab.id],
  }) as { client_id: string }).client_id;
  await h.db.$client.execute({
    sql: "insert into auth_events (id, occurred_at, type, source, outcome, account_id, client_id) values (?, ?, 'federated_sign_in', 'sso', 'success', ?, ?)",
    args: [randomUUID(), Date.now(), people.owner.id, owned],
  });
  await h.access.createGrant(h.seeded, { resourceId: lab.id, userId: people.owner.id });

  await h.visit(page, "/admin/apps");
  const row = page.getByRole("row").filter({ hasText: h.name("Só do proprietário") });
  assert.match(await row.innerText(), /Nenhuma registrada/);
  await h.visit(pages.owner, "/admin/apps");
  assert.equal(await pages.owner.getByRole("row").filter({ hasText: h.name("Só do proprietário") }).locator("time").count(), 1);

  await h.visit(page, `/admin/apps/${owned}`);
  await page.getByText("Nenhuma entrada registrada").waitFor();
  await page.getByRole("checkbox", { name: lab.name }).uncheck();
  await page.getByRole("button", { name: "Revisar impacto" }).click();
  const review = page.getByRole("region", { name: "Revisar impacto" });
  await review.getByText("Proprietários com esse acesso também são afetados").waitFor();
  assert.match(await review.innerText(), new RegExp(people.ana.name));
  for (const data of [people.owner.name, people.owner.email, people.owner.id]) {
    assert.ok(!(await page.content()).includes(data), "owner data reached a community_admin");
  }
  await review.getByRole("button", { name: "Voltar" }).click();
  assert.equal((await h.federation.clients.get(h.seeded, clientId)).enabled, true);
});

test("an MCP application shows its fixed permission and resource", async () => {
  const page = pages.owner;
  await h.visit(page, "/admin/apps/new");
  await page.getByRole("radio", { name: "Servidor MCP" }).check();
  assert.equal(await page.getByRole("checkbox").count(), 0, "no choices that would be invalid");
  await page.getByText("Os dois são fixos para um servidor MCP").waitFor();
  await page.getByText(setting("PORTO_TEST_MCP_RESOURCE_URL")).first().waitFor();
  await page.getByLabel("Nome", { exact: true }).fill(h.name("Servidor MCP"));
  await page.getByLabel("Endereços de retorno", { exact: true }).fill(callback);
  await page.getByLabel("Endereço que recebe o aviso de saída").fill(allowedLogout);
  await accessible(page, "new MCP application");
  await capture(page, "app-new-mcp");
  await page.getByRole("button", { name: "Registrar aplicativo" }).click();
  await page.getByRole("button", { name: "Já guardei, ocultar o segredo" }).click();
  await page.getByText("O segredo não está mais nesta página.").waitFor();
  await page.getByRole("link", { name: "Abrir o aplicativo" }).click();
  await page.getByRole("heading", { level: 1, name: h.name("Servidor MCP") }).waitFor();
  await page.waitForLoadState("networkidle");
  await page.getByText("Este servidor recebe um token de acesso com").waitFor();
  assert.equal(await page.getByRole("checkbox").count(), 0);
  await accessible(page, "MCP application");
});

test("the screens are closed to signed-out people, members, and administrators without a second factor", async () => {
  const paths = ["/admin/apps", "/admin/apps/new", appPath];
  const signedOut = (await h.chromium.session()).page;
  for (const path of paths) {
    await h.visit(signedOut, path);
    assert.equal(new URL(signedOut.url()).pathname, "/sso/sign-in");
    assert.equal(new URL(signedOut.url()).searchParams.get("return_to"), path);
    await h.visit(pages.member, path);
    await pages.member.getByRole("heading", { name: "Você não tem acesso à administração" }).waitFor();
    const html = await pages.member.content();
    assert.ok(!html.includes(appName) && !html.includes(forum.redirectUri), `${path} shows data to a member`);
  }
});

test("a Server Action sent with another session is refused, and an expired session says so", async () => {
  const page = pages.owner;
  const clientId = appPath.split("/").at(-1)!;
  const before = (await h.federation.clients.get(h.seeded, clientId)).updatedAt!.getTime();
  await h.visit(page, appPath);
  // Capture the real request that replaces the secret and stop it before it reaches Porto.
  let captured: { url: string; headers: Record<string, string>; body: string } | undefined;
  await page.route("**/admin/apps/**", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    captured = { url: request.url(), headers: await request.allHeaders(), body: request.postData()! };
    return route.abort();
  });
  await page.getByRole("button", { name: "Trocar segredo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Trocar segredo" }).click();
  await page.getByText("Não sabemos se a mudança foi salva").waitFor();
  await page.unroute("**/admin/apps/**");
  assert.ok(captured?.headers["next-action"], "the request names a Server Action");
  const replay = async (context: BrowserContext) => {
    const headers = Object.fromEntries(Object.entries(captured!.headers)
      .filter(([header]) => !header.startsWith(":") && !["cookie", "content-length", "host"].includes(header)));
    return (await context.request.post(captured!.url, { headers, data: captured!.body, maxRedirects: 0 })).text();
  };
  assert.match(await replay(pages.member.context()), /"reason":"forbidden"/);
  assert.match(await replay((await h.chromium.session()).page.context()), /"reason":"signed_out"/);
  assert.equal((await h.federation.clients.get(h.seeded, clientId)).updatedAt!.getTime(), before);

  await h.visit(page, appPath);
  const current = await h.latestSession(people.owner.id);
  const signedInAt = new Date();
  await h.db.update(sessions).set({ createdAt: new Date(Date.now() - 13 * 3_600_000) }).where(eq(sessions.id, current));
  await page.getByLabel("Nome", { exact: true }).fill(h.name("Outro nome"));
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await page.getByText("Sua sessão expirou.").waitFor();
  assert.equal(await page.getByRole("link", { name: "Entrar novamente" }).getAttribute("href"),
    `/sso/sign-in?return_to=${encodeURIComponent(appPath)}`);
  await h.db.update(sessions).set({ createdAt: signedInAt }).where(eq(sessions.id, current));
});

test("deleting asks for the application's name", async () => {
  const page = pages.owner;
  await page.setViewportSize({ width: 360, height: 740 });
  await h.visit(page, "/admin/apps");
  await noSidewaysScroll(page, "list at 360");
  await accessible(page, "list at 360");
  await press(page, page.getByRole("link", { name: appName }));
  await page.getByRole("heading", { level: 1, name: appName }).waitFor();
  await page.waitForLoadState("networkidle");
  await noSidewaysScroll(page, "application at 360");
  await accessible(page, "application at 360");
  await press(page, page.getByRole("button", { name: "Excluir aplicativo" }));
  const dialog = page.getByRole("alertdialog");
  const confirm = dialog.getByRole("button", { name: "Excluir aplicativo" });
  await dialog.waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await tabTo(page, dialog.getByRole("textbox"));
  await page.keyboard.type(appName);
  await accessible(page, "delete dialog");
  await capture(page, "app-delete-dialog");
  await press(page, confirm);
  await page.getByText("Aplicativo excluído.").waitFor();
  assert.equal((await trySignIn()).signedIn, false);
  await h.visit(page, appPath);
  await page.getByRole("heading", { name: "Aplicativo não encontrado" }).waitFor();
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.deepEqual(h.errors, [], "errors on the console");
});
