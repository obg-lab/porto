// The panel's Histórico screen (Spec 008, delivery 4) in Chromium against a running Porto. Events come from the
// domain modules and from rows written directly, on the disposable database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { authEvents } from "../../src/identity/schema";
import { accessible, capture, type Harness, noSidewaysScroll, panelHarness, tabTo } from "./admin-support";

const callback = "https://app.example.test/callback";
const allowedLogout = "https://app.example.test/logout";
let h: Harness;
let appId = "";
let appName = "";
const people = {} as Record<"owner" | "admin" | "ana" | "caio" | "gone", { id: string; name: string; email: string }>;
const pages = {} as Record<"owner" | "admin" | "member", Page>;
// Before every other event of this file, so the period filter can leave it out.
const old = new Date("2026-03-10T15:30:45.000Z");

async function press(page: Page, target: ReturnType<Page["locator"]>, key = "Enter") {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

const row = (page: Page, text: string | RegExp) => page.getByRole("row").filter({ hasText: text });
const rows = (page: Page) => page.locator("table.history tbody tr");
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

const event = (values: Partial<typeof authEvents.$inferInsert> & Pick<typeof authEvents.$inferInsert, "type">) => ({
  id: randomUUID(), occurredAt: new Date(), source: "sso" as const, outcome: "success" as const, ...values,
});

before(async () => {
  h = await panelHarness(process.env);
  appName = h.name("Curso de Git");
  const register = (title: string) => h.federation.register(h.seeded, {
    name: title, redirectUris: [callback], allowedScopes: ["openid"], backchannelLogoutUri: allowedLogout, postLogoutRedirectUris: [],
  }) as Promise<{ client_id: string }>;
  people.owner = await h.person("Olga Dona", "owner");
  people.admin = await h.person("Heitor Admin", "community_admin");
  people.ana = await h.person("Ana Historia", "member");
  people.caio = await h.person("Caio Historia", "member");
  people.gone = await h.person("Saiu Historia", "member");
  appId = (await register(appName)).client_id;
  const lab = await h.access.createResource(h.seeded, { key: `hist-${h.tag}`, name: h.name("Laboratório"), type: "application" });
  await h.access.createGrant(people.owner.id, { resourceId: lab.id, userId: people.gone.id });
  await h.identity.remove(h.seeded, people.gone.id);
  const minute = Date.now() - 3_600_000;
  await h.db.insert(authEvents).values([
    ...Array.from({ length: 55 }, (_, index) => event({
      type: "porto_sign_out", accountId: people.ana.id, occurredAt: new Date(minute - index * 1000),
    })),
    event({ type: "federated_sign_in", accountId: people.ana.id, clientId: appId, occurredAt: old }),
    event({ type: "client_sign_out", outcome: "failure", accountId: people.ana.id, clientId: appId }),
    event({ type: "porto_sign_in", accountId: people.owner.id, clientId: appId }),
  ]);
  pages.owner = await h.signedIn(people.owner, { secondFactor: true });
  pages.admin = await h.signedIn(people.admin, { secondFactor: true });
  pages.member = await h.signedIn(people.caio);
}, { timeout: 240_000 });

after(async () => {
  await h?.close();
});

test("an owner filters by person with only a keyboard, pages by cursor, and reads events in words", async () => {
  const page = pages.owner;
  await h.visit(page, "/admin/history");
  await page.getByRole("navigation", { name: "Administração" }).getByRole("link", { name: "Histórico" }).waitFor();
  await accessible(page, "history");

  await tabTo(page, page.getByLabel("Pessoa (nome ou e-mail)"));
  await page.keyboard.type(people.ana.email);
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.searchParams.has("userId"));
  await page.getByText(`Pessoa: ${people.ana.name}`).waitFor();
  await page.getByText("50 eventos nesta página").waitFor();
  assert.deepEqual(query(page), { userId: people.ana.id });
  await row(page, `${appName} não confirmou o encerramento da sessão de ${people.ana.name}`).getByText("Falhou").waitFor();
  await capture(page, "history");

  await press(page, page.getByRole("link", { name: "Próxima página" }));
  await page.getByText("7 eventos nesta página").or(page.getByText("8 eventos nesta página")).waitFor();
  assert.ok(query(page).cursor);
  assert.equal(query(page).userId, people.ana.id, "the filter is kept");
  await row(page, `${people.ana.name} entrou em ${appName}`).waitFor();
  await press(page, page.getByRole("link", { name: "Voltar ao início" }));
  await page.getByText("50 eventos nesta página").waitFor();
  await page.waitForLoadState("networkidle");

  await tabTo(page, page.getByRole("combobox", { name: "Categoria", exact: true }));
  await page.keyboard.type("Entradas");
  await tabTo(page, page.getByRole("combobox", { name: "Evento", exact: true }));
  await page.keyboard.type("Entrada em aplicativo");
  await tabTo(page, page.getByRole("combobox", { name: "Resultado", exact: true }));
  await page.keyboard.type("Conclu"); // Type-ahead. Playwright inserts an accented letter as text, which moves focus.
  await press(page, page.getByRole("button", { name: "Filtrar" }));
  await page.getByText("1 evento nesta página").waitFor();
  assert.deepEqual(query(page), { category: "authentication", type: "federated_sign_in", outcome: "success", userId: people.ana.id });
  await accessible(page, "filtered history");

  // Local time is shown; the exact UTC time is one switch away.
  const exact = page.getByText("2026-03-10 15:30:45.000 UTC");
  assert.equal(await exact.isVisible(), false);
  assert.equal(await rows(page).locator("time").getAttribute("datetime"), old.toISOString());
  await press(page, page.getByRole("button", { name: "Mostrar horário UTC exato" }), "Space");
  await exact.waitFor();
  await accessible(page, "exact time");

  await press(page, page.getByRole("link", { name: "Remover pessoa" }));
  await page.waitForURL((url) => !url.searchParams.has("userId"));
  await press(page, page.getByRole("link", { name: "Limpar filtros" }).first());
  await page.waitForURL(`${h.origin}/admin/history`);
});

test("the address that the overview links to opens with its filters filled in", async () => {
  const page = pages.owner;
  const from = new Date(Date.now() - 7 * 86_400_000).toISOString();
  await h.visit(page, `/admin/history?type=client_sign_out&outcome=failure&from=${encodeURIComponent(from)}`);
  await row(page, `não confirmou o encerramento da sessão de ${people.ana.name}`).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Evento", exact: true }).inputValue(), "client_sign_out");
  assert.equal(await page.getByRole("combobox", { name: "Resultado", exact: true }).inputValue(), "failure");
  assert.match(await page.getByLabel("A partir de").inputValue(), /^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
  // Filtering again keeps the exact time of the address.
  await page.getByRole("combobox", { name: "Aplicativo", exact: true }).selectOption(appId);
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.waitForURL((url) => url.searchParams.get("clientId") === appId);
  assert.equal(query(page).from, from);
  await page.getByText("1 evento nesta página").waitFor();
});

test("periods, people with similar names, deleted accounts, and empty results are explained", async () => {
  const page = pages.owner;
  await h.visit(page, `/admin/history?clientId=${appId}`);
  await page.getByLabel("Antes de").fill("2026-04-01T00:00");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByText("1 evento nesta página").waitFor();
  assert.match(query(page).to, /^2026-0(3-31|4-01)T/);
  await row(page, `${people.ana.name} entrou em ${appName}`).waitFor();

  await page.getByLabel("A partir de").fill("2026-05-01T00:00");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByText("O fim do período precisa ser depois do início.").waitFor();
  await page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.name === "toLocal");
  assert.equal(await page.getByLabel("Antes de").inputValue(), "2026-04-01T00:00", "typed values are kept");
  await accessible(page, "invalid period");
  await capture(page, "history-invalid-period");

  await h.visit(page, "/admin/history");
  await page.getByLabel("Pessoa (nome ou e-mail)").fill(`Historia ${h.tag}`);
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByRole("heading", { name: "Escolha a pessoa" }).waitFor();
  await accessible(page, "choose a person");
  await capture(page, "history-people");
  await page.getByRole("region", { name: "Escolha a pessoa" }).getByRole("link", { name: people.caio.name }).click();
  await page.waitForURL((url) => url.searchParams.get("userId") === people.caio.id);

  await page.getByLabel("Pessoa (nome ou e-mail)").fill("ninguem-com-este-nome");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByText("Nenhuma conta encontrada com esse nome ou e-mail.").waitFor();
  assert.equal(await page.getByLabel("Pessoa (nome ou e-mail)").inputValue(), "ninguem-com-este-nome");

  await h.visit(page, `/admin/history?userId=${people.gone.id}&type=access_granted`);
  await row(page, `${people.owner.name} deu acesso manual a ${h.name("Laboratório")} para Conta excluída`).waitFor();
  await page.getByText("Pessoa: conta excluída ou não encontrada").waitFor();

  await h.visit(page, `/admin/history?clientId=${appId}&type=mfa_locked`);
  await page.getByText("Nenhum evento corresponde aos filtros.").waitFor();
  await accessible(page, "no results");
  await capture(page, "history-empty-filtered");
  await h.visit(page, "/admin/history?cursor=nonsense");
  await page.getByText("Essa página do histórico não existe mais.").waitFor();
});

test("a community_admin sees no owner data in the history", async () => {
  const page = pages.admin;
  await h.visit(page, `/admin/history?clientId=${appId}`);
  await row(page, `${people.ana.name} entrou em ${appName}`).waitFor();
  for (const data of [people.owner.name, people.owner.id]) {
    assert.ok(!(await page.content()).includes(data), "owner data reached a community_admin");
  }
  await h.visit(page, `/admin/history?userId=${people.owner.id}`);
  await page.getByText("Nenhum evento corresponde aos filtros.").waitFor();
  assert.ok(!(await page.content()).includes(people.owner.name));
  await h.visit(page, "/admin/history");
  await page.getByLabel("Pessoa (nome ou e-mail)").fill(people.owner.email);
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByText("Nenhuma conta encontrada").waitFor();
  // An owner who only acted is not named.
  await h.visit(page, `/admin/history?userId=${people.gone.id}`);
  assert.ok(!(await page.content()).includes(people.owner.name));
});

test("the history is closed to others, and fits 360 px", async () => {
  const signedOut = (await h.chromium.session()).page;
  await h.visit(signedOut, "/admin/history?outcome=failure");
  assert.equal(new URL(signedOut.url()).pathname, "/sso/sign-in");
  assert.equal(new URL(signedOut.url()).searchParams.get("return_to"), "/admin/history?outcome=failure");
  await h.visit(pages.member, "/admin/history");
  await pages.member.getByRole("heading", { name: "Você não tem acesso à administração" }).waitFor();
  assert.ok(!(await pages.member.content()).includes(people.ana.name));

  const page = pages.owner;
  await page.setViewportSize({ width: 360, height: 740 });
  await h.visit(page, `/admin/history?userId=${people.ana.id}`);
  await noSidewaysScroll(page, "history at 360");
  await accessible(page, "history at 360");
  const more = page.getByRole("button", { name: /^Mais filtros/ });
  assert.equal(await page.getByLabel("Categoria").isVisible(), false);
  await page.getByText(`Pessoa: ${people.ana.name}`).waitFor();
  await more.click();
  await page.getByLabel("A partir de").fill("2026-05-01T00:00");
  await page.getByLabel("Antes de").fill("2026-04-01T00:00");
  await page.getByRole("button", { name: "Filtrar" }).click();
  // A mistake in a hidden field opens the filters, or nobody would see it.
  await page.getByText("O fim do período precisa ser depois do início.").waitFor();
  await page.waitForFunction(() => (document.activeElement as HTMLInputElement | null)?.name === "toLocal");
  await noSidewaysScroll(page, "open history filters at 360");
  await accessible(page, "open history filters at 360");
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.deepEqual(h.errors, [], "errors on the console");
});
