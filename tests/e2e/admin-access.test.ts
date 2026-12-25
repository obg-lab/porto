// Spec 008 delivery 2 in Chromium: Grupos e recursos, Visão geral, and the states the member screens share.
// Runs against its own Porto, because the first-use screens need an installation nobody has touched.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { Locator, Page } from "playwright";
import { createAccess } from "../../src/access/service";
import { oauthClient } from "../../src/identity/federation-schema";
import { authEvents } from "../../src/identity/schema";
import { startPorto } from "../functional/server";
import {
  accessible, capture, type Harness, noSidewaysScroll, panelHarness, review, row, tabTo,
} from "./admin-support";
import { assertAccessible, assertFillsWindow } from "./support";

type Account = { id: string; name: string; email: string };
let porto: Awaited<ReturnType<typeof startPorto>>;
let domain: Harness;
const people = {} as Record<"owner" | "admin" | "ana" | "bia", Account>;
const pages = {} as Record<"owner" | "admin", Page>;
const things = {} as { lab: { id: string; name: string }; group: { id: string; name: string } };

const matrix = (page: Page) => page.getByRole("region", { name: "Recursos por grupo de membros" });
const cell = (page: Page, state: "Incluído" | "Não incluído", resource: string, group: string) =>
  page.getByRole("button", { name: `${state}: ${resource} no grupo ${group}`, exact: true });
const focused = (target: Locator) => target.evaluate((element) => element === document.activeElement);
const entitled = async (userId: string) =>
  (await domain.access.userAccess(domain.seeded, userId)).filter((entry) => entry.entitled).map((entry) => entry.resource.name);

before(async () => {
  porto = await startPorto();
  domain = await panelHarness({ ...porto.testEnvironment });
  people.owner = await domain.person("Marina Prado", "owner");
  people.admin = await domain.person("Rafa Reis", "community_admin");
  pages.owner = await domain.signedIn(people.owner, { secondFactor: true });
  pages.admin = await domain.signedIn(people.admin, { secondFactor: true });
  // Signing in needed a client. Remove it: the first screens are those of a new installation.
  await domain.db.delete(oauthClient);
}, { timeout: 300_000 });

after(async () => {
  await domain?.close();
  await porto?.stop();
});

test("a new installation shows the steps left and says what resources and groups are for", async () => {
  const page = pages.owner;
  await domain.visit(page, "/admin");
  const steps = page.getByRole("region", { name: "Configure sua comunidade" });
  const items = await steps.getByRole("listitem").allInnerTexts();
  assert.deepEqual(items.map((item) => item.replace(/\s+/g, " ").replace(" :", ":").trim()), [
    "Falta: Criar um recurso", "Falta: Conectar um aplicativo", "Falta: Adicionar um membro", "Falta: Dar acesso a um recurso",
  ]);
  assert.ok(!(await page.locator("main").innerText()).includes("sem nenhum acesso"));
  await accessible(page, "overview of a new installation");
  assert.equal(await page.title(), "Visão geral | Administração | Porto");
  await page.getByRole("complementary", { name: "Menu do Porto" }).getByText("Marina Prado").waitFor();
  await assertFillsWindow(page, "overview");
  await capture(page, "overview-first-use");

  await page.getByRole("navigation", { name: "Administração" }).getByRole("link", { name: "Grupos e recursos" }).click();
  await page.getByText("Um recurso é algo que os membros abrem").waitFor();
  await page.getByRole("link", { name: "Criar recurso" }).waitFor();
  await page.getByRole("link", { name: "Criar grupo de membros" }).waitFor();
  assert.equal(await page.getByRole("table").count(), 0);
  await accessible(page, "first use of groups and resources");
  await capture(page, "access-first-use");
});

test("with only a keyboard: create a resource and a group, include it, and see who gains access", async () => {
  const page = pages.owner;
  things.lab = { id: "", name: domain.name("Laboratório de Git") };
  things.group = { id: "", name: domain.name("Oficina") };

  await domain.visit(page, "/admin");
  await tabTo(page, page.getByRole("link", { name: "Criar um recurso" }));
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { level: 1, name: "Criar recurso" }).waitFor();
  await page.waitForLoadState("networkidle");
  await tabTo(page, page.getByLabel("Nome", { exact: true }));
  await page.keyboard.type(things.lab.name);
  await tabTo(page, page.getByLabel("Identificador"));
  await page.keyboard.type("Lab Git"); // Not a valid identifier.
  await tabTo(page, page.getByLabel("Endereço (opcional)"));
  await page.keyboard.type("http://lab.example.test");
  await page.keyboard.press("Enter");
  await page.getByText("letras minúsculas sem acento").and(page.locator("[data-slot=field-error]")).waitFor();
  await page.getByText("comece com https://").and(page.locator("[data-slot=field-error]")).waitFor();
  assert.equal(await page.getByLabel("Nome", { exact: true }).inputValue(), things.lab.name, "typed values are kept");
  assert.ok(await focused(page.getByLabel("Identificador")), "focus moves to the first invalid field");
  await accessible(page, "invalid resource");
  await capture(page, "resource-invalid");
  // This installation has an MCP server configured, so an API can be chosen.
  assert.equal(await page.getByLabel("Tipo").count(), 1);
  await page.keyboard.press("Control+A");
  await page.keyboard.type("lab-git");
  await tabTo(page, page.getByLabel("Endereço (opcional)"));
  await page.keyboard.press("Control+A");
  await page.keyboard.type("https://lab.example.test");
  await page.keyboard.press("Enter");
  await page.getByText("Recurso criado.").waitFor();
  await page.waitForURL(`${domain.origin}/admin/access`);
  things.lab.id = (await domain.access.listResources(domain.seeded))[0].id;

  await page.getByText("Crie um grupo de membros").waitFor();
  await accessible(page, "resources without groups");
  await tabTo(page, page.getByRole("link", { name: "Criar grupo de membros" }));
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { level: 1, name: "Criar grupo de membros" }).waitFor();
  await page.waitForLoadState("networkidle");
  await tabTo(page, page.getByLabel("Nome", { exact: true }));
  await page.keyboard.type(things.group.name);
  await page.keyboard.press("Enter");
  await page.getByText("Grupo de membros criado.").waitFor();
  things.group.id = (await domain.access.listMemberGroups(domain.seeded))[0].id;

  people.ana = await domain.person("Ana Lima", "member");
  await domain.access.addMember(domain.seeded, things.group.id, people.ana.id);
  await domain.visit(page, "/admin/access");
  await page.getByRole("link", { name: "lab.example.test" }).or(page.getByText("https://lab.example.test")).first().waitFor();
  const excluded = cell(page, "Não incluído", things.lab.name, things.group.name);
  await tabTo(page, excluded);
  await page.keyboard.press("Enter");
  await review(page).getByText("1 pessoa ganha acesso").waitFor();
  assert.match(await review(page).innerText(), new RegExp(`${people.ana.name}\\s+${things.lab.name}`));
  assert.deepEqual(await entitled(people.ana.id), [], "the review saves nothing");
  await accessible(page, "matrix review");
  await capture(page, "matrix-review");
  await tabTo(page, review(page).getByRole("button", { name: `Dar acesso a ${people.ana.name}` }));
  await page.keyboard.press("Enter");
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  assert.deepEqual(await entitled(people.ana.id), [things.lab.name]);
  const included = cell(page, "Incluído", things.lab.name, things.group.name);
  await included.waitFor();
  await tabTo(page, review(page).getByRole("button", { name: "Fechar" }));
  await page.keyboard.press("Enter");
  await included.and(page.locator(":focus")).waitFor();
  await accessible(page, "matrix");
  await capture(page, "matrix");
});

test("manual grants are counted and link to exactly those people", async () => {
  const page = pages.owner;
  people.bia = await domain.person("Bia Souza", "member");
  await domain.access.createGrant(domain.seeded, { resourceId: things.lab.id, userId: people.bia.id });
  await domain.visit(page, "/admin/access");
  await page.getByRole("link", { name: "1 concessão manual" }).click();
  await page.getByText("1 conta nesta página").waitFor();
  await row(page, people.bia.email).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("directResourceId"), things.lab.id);
  assert.equal(await page.getByLabel("Concessão manual de").inputValue(), things.lab.id);
});

test("deleting lists what has to be removed first, and renaming and deleting work", async () => {
  const page = pages.owner;
  await domain.visit(page, "/admin/access");
  await matrix(page).getByRole("link", { name: things.lab.name }).click();
  await page.getByRole("heading", { level: 1, name: things.lab.name }).waitFor();
  await page.waitForLoadState("networkidle");
  await accessible(page, "resource");
  await capture(page, "resource");
  const remove = page.getByRole("button", { name: "Excluir recurso" });
  await remove.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await accessible(page, "delete resource dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.textContent === "Excluir recurso");
  await remove.click();
  await dialog.getByRole("button", { name: "Excluir recurso" }).click();
  await page.getByText("Ainda está em uso.").waitFor();
  await page.getByRole("link", { name: `O grupo ${things.group.name} inclui este recurso` }).waitFor();
  await page.getByRole("link", { name: `Concessão manual para ${people.bia.name}` }).waitFor();
  await accessible(page, "resource in use");
  await capture(page, "resource-in-use");

  const other = await domain.access.createResource(domain.seeded, { key: `forum-${domain.tag}`, name: domain.name("Fórum"), type: "application" });
  await domain.visit(page, `/admin/access/resources/${other.id}`);
  await page.getByLabel("Nome", { exact: true }).fill(domain.name("Fórum Discourse"));
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await page.getByText("Alterações salvas.").waitFor();
  await page.getByRole("heading", { level: 1, name: domain.name("Fórum Discourse") }).waitFor();
  await page.getByRole("button", { name: "Excluir recurso" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Excluir recurso" }).click();
  await page.getByText("Recurso excluído.").waitFor();
  assert.equal((await domain.access.listResources(domain.seeded)).length, 1);

  // Once the MCP server has its resource, the form says why the type is no longer offered.
  const mcpResource = "http://127.0.0.1:9/mcp";
  const api = await createAccess(domain.db, { mcpResource }).createResource(domain.seeded,
    { key: `mcp-${domain.tag}`, name: domain.name("MCP"), type: "api", audience: mcpResource });
  await domain.visit(page, "/admin/access/resources/new");
  await page.getByText("O servidor MCP desta instalação já tem um recurso.").waitFor();
  assert.equal(await page.getByLabel("Tipo").count(), 0);
  await domain.access.removeResource(domain.seeded, api.id);

  await domain.visit(page, `/admin/access/groups/${things.group.id}`);
  await page.getByRole("button", { name: "Excluir grupo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Excluir grupo" }).click();
  await page.getByRole("link", { name: `${people.ana.name} participa do grupo` }).waitFor();
  await accessible(page, "group in use");
  await capture(page, "group-in-use");
  await page.getByLabel("Nome", { exact: true }).fill(domain.name("Turma"));
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await page.getByText("Alterações salvas.").waitFor();
  things.group.name = domain.name("Turma");

  const empty = await domain.access.createMemberGroup(domain.seeded, { name: domain.name("Vazio") });
  await domain.visit(page, "/admin/access/groups/new");
  await page.getByLabel("Nome", { exact: true }).fill(empty.name);
  await page.getByRole("button", { name: "Criar grupo de membros" }).click();
  await page.getByText("Já existe um grupo com este nome.").and(page.locator("[data-slot=field-error]")).waitFor();
  await domain.visit(page, `/admin/access/groups/${empty.id}`);
  await page.getByRole("button", { name: "Excluir grupo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Excluir grupo" }).click();
  await page.getByText("Grupo de membros excluído.").waitFor();

  // Removing the group's access goes through the same review.
  await cell(page, "Incluído", things.lab.name, things.group.name).click();
  await review(page).getByRole("button", { name: `Remover acesso de ${people.ana.name}` }).click();
  await review(page).getByText("podem levar até 60 minutos").waitFor();
  assert.deepEqual(await entitled(people.ana.id), []);
  await cell(page, "Não incluído", things.lab.name, things.group.name).waitFor();
});

test("the overview shows what needs attention and each count opens its list", async () => {
  const page = pages.owner;
  await domain.federation.register(domain.seeded, {
    name: domain.name("Cursos"), redirectUris: ["https://app.example.test/callback"], allowedScopes: ["openid"],
    backchannelLogoutUri: "https://app.example.test/logout", postLogoutRedirectUris: [],
  });
  await domain.db.insert(authEvents).values({
    id: randomUUID(), occurredAt: new Date(Date.now() - 3_600_000), type: "client_sign_out", source: "sso", outcome: "failure",
  });
  await domain.visit(page, "/admin");
  assert.equal(await page.getByRole("region", { name: "Configure sua comunidade" }).count(), 0, "every step is done");
  const failed = page.getByRole("link", { name: "1 aviso de saída falhou nos últimos 7 dias" });
  const query = new URL(await failed.getAttribute("href") ?? "", domain.origin).searchParams;
  assert.deepEqual([query.get("type"), query.get("outcome")], ["client_sign_out", "failure"]);
  assert.ok(Math.abs(Date.now() - 7 * 86_400_000 - Date.parse(query.get("from")!)) < 120_000);
  const without = page.getByRole("link", { name: /contas sem nenhum acesso/ });
  const count = Number((await without.innerText()).match(/\d+/)![0]);
  await accessible(page, "overview");
  await capture(page, "overview");
  await without.click();
  await page.getByText(`${count} contas nesta página`).waitFor();
  assert.equal(await page.locator("select[name=access]").inputValue(), "none");
  assert.equal(await row(page, people.bia.email).count(), 0);
  await row(page, people.ana.email).waitFor();
  await capture(page, "members-without-access");
});

test("a community_admin manages access without seeing owners, and others are refused", async () => {
  await domain.access.addMember(domain.seeded, things.group.id, people.owner.id);
  await domain.access.addMember(domain.seeded, things.group.id, people.ana.id);
  const page = pages.admin;
  await domain.visit(page, "/admin/access");
  assert.ok(!(await page.content()).includes(people.owner.name));
  await cell(page, "Não incluído", things.lab.name, things.group.name).click();
  await review(page).getByText("Outra conta, que você não pode ver, também é afetada.").waitFor();
  assert.ok(!(await review(page).innerText()).includes(people.owner.name));
  await review(page).getByRole("button", { name: `Dar acesso a ${people.ana.name}` }).click();
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  // Bia's manual grant is counted; the owner's is not.
  await domain.access.createGrant(domain.seeded, { resourceId: things.lab.id, userId: people.owner.id });
  await domain.visit(page, "/admin/access");
  await page.getByRole("link", { name: "1 concessão manual" }).waitFor();
  await domain.visit(page, `/admin/access/groups/${things.group.id}`);
  await page.getByRole("button", { name: "Excluir grupo" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Excluir grupo" }).click();
  await page.getByText("1 conta que você não pode ver").waitFor();
  assert.ok(!(await page.content()).includes(people.owner.name));

  const paths = ["/admin/access", "/admin/access/resources/new", `/admin/access/resources/${things.lab.id}`,
    "/admin/access/groups/new", `/admin/access/groups/${things.group.id}`];
  const member = await domain.signedInWithClient(people.bia);
  const signedOut = (await domain.chromium.session()).page;
  for (const path of paths) {
    await domain.visit(member, path);
    await member.getByRole("heading", { name: "Você não tem acesso à administração" }).waitFor();
    assert.ok(!(await member.content()).includes(things.lab.name), `${path} shows data to a member`);
    await domain.visit(signedOut, path);
    assert.equal(new URL(signedOut.url()).searchParams.get("return_to"), path);
  }
});

test("at 360 px the matrix shows one resource at a time", async () => {
  const page = pages.owner;
  const forum = await domain.access.createResource(domain.seeded, { key: `zforum-${domain.tag}`, name: domain.name("Zeta Fórum"), type: "application" });
  await page.setViewportSize({ width: 360, height: 740 });
  await domain.visit(page, "/admin/access");
  const picker = page.getByLabel("Recurso mostrado");
  await picker.waitFor();
  assert.equal(await matrix(page).getByRole("row").filter({ hasText: things.lab.name }).isVisible(), true);
  assert.equal(await matrix(page).getByRole("row").filter({ hasText: forum.name }).isVisible(), false);
  await picker.selectOption({ label: forum.name });
  assert.equal(await matrix(page).getByRole("row").filter({ hasText: things.lab.name }).isVisible(), false);
  await noSidewaysScroll(page, "matrix at 360");
  await accessible(page, "matrix at 360");
  await cell(page, "Não incluído", forum.name, things.group.name).click();
  await review(page).getByRole("button", { name: /Dar acesso a/ }).click();
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  await noSidewaysScroll(page, "review at 360");
  assert.ok((await entitled(people.ana.id)).includes(forum.name));
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("with 50 groups the matrix scrolls inside itself, keeps the resource in view, and works by keyboard", async () => {
  const page = pages.owner;
  for (let index = 10; index < 60; index++) {
    await domain.access.createMemberGroup(domain.seeded, { name: `Turma ${index} ${"de programação ".repeat(index % 4)}` });
  }
  const groups = await domain.access.listMemberGroups(domain.seeded);
  await domain.visit(page, "/admin/access");
  await noSidewaysScroll(page, "matrix with 50 groups");
  const container = matrix(page);
  assert.ok(await container.evaluate((element) => element.scrollWidth > element.clientWidth * 3), "the matrix scrolls");
  const resource = container.getByRole("rowheader").first();
  const left = (await resource.boundingBox())!.x;
  // The focused cell must not be hidden behind the fixed column or cut off at the edge, going either way.
  const inView = async () => page.evaluate(() => {
    const element = document.activeElement!;
    const box = element.getBoundingClientRect();
    const fixed = element.closest("tr")!.querySelector("th")!.getBoundingClientRect();
    const frame = element.closest("[role=region]")!.getBoundingClientRect();
    return box.left >= fixed.right - 1 && box.right <= frame.right + 1;
  });
  const cells = container.getByRole("row").nth(1).getByRole("button");
  assert.equal(await cells.count(), groups.length);
  await tabTo(page, cells.first());
  for (let index = 1; index < groups.length; index++) {
    await page.keyboard.press("Tab");
    assert.ok(await inView(), `cell ${index} is hidden going forward`);
  }
  assert.ok(Math.abs((await resource.boundingBox())!.x - left) < 1, "the resource column stays");
  await page.screenshot({ path: process.env.PORTO_TEST_SHOTS ? `${process.env.PORTO_TEST_SHOTS}/matrix-50-groups-scrolled-1280.png` : undefined });
  for (let index = groups.length - 2; index >= 0; index--) {
    await page.keyboard.press("Shift+Tab");
    assert.ok(await inView(), `cell ${index} is hidden going back`);
  }
  await accessible(page, "matrix with 50 groups");
  await capture(page, "matrix-50-groups");
});

test("loading, failures, and the second factor reset are shown as such", async () => {
  const page = pages.owner;
  // Without JavaScript the streamed fallback is never swapped out: it is what shows while the data loads.
  const still = await domain.chromium.still(page);
  for (const [path, label] of [["/admin/access", "Carregando grupos e recursos…"], ["/admin", "Carregando a visão geral…"],
    ["/admin/members", "Carregando contas…"], [`/admin/members/${people.ana.id}`, "Carregando conta…"]] as const) {
    await still.goto(`${domain.origin}${path}`);
    await still.getByRole("status").filter({ hasText: label }).waitFor({ state: "attached" });
    assert.equal(await still.locator(".skeleton").isVisible(), true, path);
    assert.equal(await still.getByRole("navigation", { name: "Administração" }).isVisible(), true, "navigation stays");
    if (path === "/admin/access") await still.screenshot({ path: process.env.PORTO_TEST_SHOTS ? `${process.env.PORTO_TEST_SHOTS}/loading-1280.png` : undefined });
  }

  assert.deepEqual(domain.errors, [], "errors on the console");

  // A failed save says so and carries a request ID.
  await domain.visit(page, "/admin/access/groups/new");
  await domain.db.$client.execute("alter table member_group rename to member_group_away");
  try {
    await page.getByLabel("Nome", { exact: true }).fill("Nova turma");
    await page.getByRole("button", { name: "Criar grupo de membros" }).click();
    await page.getByText("Não foi possível confirmar se a mudança foi salva.").waitFor();
    assert.match(await page.getByText("Código da solicitação:").innerText(), /[0-9a-f-]{36}/);
    await accessible(page, "failed save");
    await capture(page, "save-failed");
    // A page that cannot load its data shows the error page.
    await page.goto(`${domain.origin}/admin/access`);
    await page.getByRole("heading", { name: "Não foi possível carregar esta página" }).waitFor();
    await page.getByRole("button", { name: "Tentar novamente" }).waitFor();
    await accessible(page, "error page");
    await capture(page, "error-page");
  } finally {
    await domain.db.$client.execute("alter table member_group_away rename to member_group");
  }
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await matrix(page).waitFor();
  domain.errors.length = 0; // The failure above is reported on the console on purpose.

  await domain.factors.enroll(people.ana.id);
  await domain.visit(page, `/admin/members/${people.ana.id}`);
  const reset = page.getByRole("button", { name: "Redefinir segundo fator" });
  await reset.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await accessible(page, "reset dialog");
  await page.screenshot({ path: process.env.PORTO_TEST_SHOTS ? `${process.env.PORTO_TEST_SHOTS}/reset-dialog-1280.png` : undefined });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.textContent === "Redefinir segundo fator");
  assert.equal(Boolean(await domain.factors.enabled(domain.db, people.ana.id)), true, "cancelling keeps the factor");
  await reset.click();
  await dialog.getByRole("button", { name: "Redefinir segundo fator" }).click();
  await page.getByText("Segundo fator redefinido.").waitFor();
  assert.equal(Boolean(await domain.factors.enabled(domain.db, people.ana.id)), false);
  assert.deepEqual(domain.errors, [], "errors on the console");
});

test("the public start page shows only Porto's mark, name and tagline", async () => {
  const page = (await domain.chromium.session()).page;
  await domain.visit(page, "/");
  await page.getByRole("heading", { level: 1, name: "Porto" }).waitFor();
  assert.equal((await page.getByRole("main").innerText()).replace(/\s+/g, " ").trim(), "Porto next gen community manager");
  assert.equal(await page.getByText("next gen community manager").getAttribute("lang"), "en", "read aloud in English");
  assert.equal(await page.locator("main img").evaluateAll((images) =>
    images.length > 0 && images.every((image) => (image as HTMLImageElement).naturalWidth > 0)), true, "the mark loads");
  await assertAccessible(page, "start page");
  await noSidewaysScroll(page, "start page");
  await assertFillsWindow(page, "start page");
  await capture(page, "start");
});

test("an address that does not exist gets a page of Porto's own, in Portuguese", async () => {
  const page = (await domain.chromium.session()).page;
  assert.equal((await domain.visit(page, "/nao-existe")).status(), 404);
  await page.getByRole("heading", { level: 1, name: "Página não encontrada" }).waitFor();
  assert.equal(await page.title(), "Página não encontrada | Porto");
  await assertAccessible(page, "not found");
  await assertFillsWindow(page, "not found");
  await page.getByRole("link", { name: "Ir para Minha conta" }).click();
  await page.waitForURL(/\/sso\/sign-in\?return_to=%2Faccount$/);
});
