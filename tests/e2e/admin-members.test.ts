// The panel's member screens (Spec 008, delivery 1) in Chromium against a running Porto.
// Setup goes through the domain modules on the disposable database: the second factor and the panel's own
// sign-in have no screens yet. Each person signs in through the real sign-in page, started by a client.
// Set PORTO_TEST_SHOTS to a directory to keep screenshots of the screens at four widths.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import type { BrowserContext, Page } from "playwright";
import { session as sessions } from "../../src/identity/federation-schema";
import {
  acceptInvitation, accessible, capture, chooseByKeyboard, type Harness, noSidewaysScroll, panelHarness, review, row, shots, tabTo,
} from "./admin-support";

let domain: Harness;
let origin: string;
let tag: string;
const people = {} as Record<"owner" | "admin" | "ana" | "caio", { id: string; name: string; email: string }>;
const things = {} as Record<"lab" | "forum", { id: string; name: string }> & { group: { id: string; name: string } };
const pages = {} as Record<"owner" | "admin" | "member", Page>;
const name = (text: string) => domain.name(text);
const email = (text: string) => domain.email(text);
const person: Harness["person"] = (...args) => domain.person(...args);
const signedIn: Harness["signedIn"] = (...args) => domain.signedIn(...args);
const visit: Harness["visit"] = (...args) => domain.visit(...args);
const latestSession: Harness["latestSession"] = (...args) => domain.latestSession(...args);

const entitled = async (userId: string, resourceId: string) =>
  (await domain.access.userAccess(domain.seeded, userId)).find((entry) => entry.resource.id === resourceId)!.entitled;

before(async () => {
  domain = await panelHarness(process.env);
  ({ origin, tag } = domain);
  people.owner = await person("Marina Prado", "owner");
  people.admin = await person("Rafa Reis", "community_admin");
  people.ana = await person("Ana Lima", "member");
  people.caio = await person("Caio Nunes", "member");
  pages.owner = await signedIn(people.owner, { secondFactor: true });
  pages.admin = await signedIn(people.admin, { secondFactor: true });
  pages.member = await signedIn(people.caio);
}, { timeout: 180_000 });

after(() => domain?.close());

test("the panel is closed to anyone who is not a current administrator with a second factor", async () => {
  const signedOut = (await domain.chromium.session()).page;
  await visit(signedOut, "/admin/members?q=ana");
  assert.equal(new URL(signedOut.url()).pathname, "/sso/sign-in");
  assert.equal(new URL(signedOut.url()).searchParams.get("return_to"), "/admin/members?q=ana");

  for (const path of ["/admin", "/admin/members", `/admin/members/${people.ana.id}`, "/admin/members/new"]) {
    await visit(pages.member, path);
    await pages.member.getByRole("heading", { name: "Você não tem acesso à administração" }).waitFor();
    assert.ok(!(await pages.member.content()).includes(people.ana.email), `${path} shows data to a member`);
  }
  await accessible(pages.member, "access denied");
  await capture(pages.member, "access-denied");

  const withoutFactor = await signedIn(await person("Sem Fator", "community_admin"));
  await withoutFactor.goto(`${origin}/admin/members`);
  assert.equal(new URL(withoutFactor.url()).pathname, "/sso/mfa/setup");
  assert.equal(new URL(withoutFactor.url()).searchParams.get("return_to"), "/admin/members");

  const response = await visit(pages.owner, "/admin/members");
  assert.match(response.headers()["cache-control"], /no-store/);
});

test("an owner finds people by search and filters kept in the URL, page by page", async () => {
  const page = pages.owner;
  things.group = await domain.access.createMemberGroup(domain.seeded, { name: name("Oficina") });
  await domain.access.addMember(domain.seeded, things.group.id, people.ana.id);

  await visit(page, "/admin/members");
  assert.equal(await page.locator("html").getAttribute("lang"), "pt-BR");
  await page.getByRole("navigation", { name: "Administração" }).getByRole("link", { name: "Membros" }).waitFor();
  assert.deepEqual((await page.getByRole("navigation", { name: "Administração" }).getByRole("link").allInnerTexts()).slice(0, 3),
    ["Visão geral", "Membros", "Grupos e recursos"]);

  await page.getByLabel("Buscar por nome ou e-mail").fill(email("ana-lima"));
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByText("1 conta nesta página").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("q"), email("ana-lima"));
  assert.match(await row(page, people.ana.email).innerText(), new RegExp(things.group.name));

  await page.getByLabel("Buscar por nome ou e-mail").fill(tag);
  await page.getByLabel("Grupo de membros").selectOption({ label: things.group.name });
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByText("1 conta nesta página").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("memberGroupId"), things.group.id);
  await accessible(page, "filtered list");

  await page.getByLabel("Papel administrativo").selectOption("community_admin");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.getByText("Nenhuma conta corresponde à busca e aos filtros.").waitFor();
  await accessible(page, "filtered empty list");
  await capture(page, "members-empty-filtered");
  await page.getByRole("link", { name: "Limpar filtros" }).first().click();
  await page.waitForURL(`${origin}/admin/members`);
  await row(page, people.ana.email).waitFor();
  assert.equal(await page.getByLabel("Buscar por nome ou e-mail").inputValue(), "");

  for (let index = 10; index < 61; index++) await person(`Paginação ${index}`, "member");
  await visit(page, `/admin/members?q=paginação-`);
  await visit(page, `/admin/members?q=Pagina&group=member`);
  await page.getByText("50 contas nesta página").waitFor();
  await page.getByRole("link", { name: "Próxima página" }).click();
  await page.getByText("1 conta nesta página").waitFor();
  assert.ok(new URL(page.url()).searchParams.get("cursor"));
  assert.equal(new URL(page.url()).searchParams.get("q"), "Pagina");
  await page.getByRole("link", { name: "Voltar ao início" }).click();
  await page.getByText("50 contas nesta página").waitFor();
});

test("an owner adds a person, gives access through a group and by hand, then removes it", async () => {
  const page = pages.owner;
  things.lab = await domain.access.createResource(domain.seeded, { key: `lab-${tag}`, name: name("Laboratório de Git"), type: "application" });
  things.forum = await domain.access.createResource(domain.seeded, { key: `forum-${tag}`, name: name("Fórum Discourse"), type: "application" });
  await domain.access.createGrant(domain.seeded, { resourceId: things.forum.id, memberGroupId: things.group.id });

  // Added as people are now: an invitation, accepted on the page its link opens.
  await visit(page, "/admin/members/new");
  await page.getByLabel("E-mail").fill(email("luiza"));
  await page.getByRole("button", { name: "Enviar convite" }).click();
  await page.getByText("Convite enviado.").waitFor();
  await acceptInvitation((await domain.chromium.session()).page, process.env.PORTO_TEST_OUTBOX_DIR!, email("luiza"),
    { name: name("Luiza Rocha"), password: domain.password });
  await visit(page, `/admin/members?q=${encodeURIComponent(email("luiza"))}`);
  await page.getByRole("link", { name: name("Luiza Rocha") }).click();
  await page.getByRole("heading", { level: 1, name: name("Luiza Rocha") }).waitFor();
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  await page.waitForLoadState("networkidle");
  assert.match(await row(page, things.forum.name).innerText(), new RegExp(`Bloqueado\\s+Requer o grupo ${things.group.name} ou uma concessão manual`));
  assert.match(await row(page, things.lab.name).innerText(), /Requer uma concessão manual/);
  await accessible(page, "new member detail");

  // Group, with the review.
  await page.getByLabel("Adicionar ao grupo").selectOption({ label: things.group.name });
  await page.getByRole("button", { name: "Revisar impacto" }).click();
  await review(page).getByText("1 pessoa ganha acesso").waitFor();
  assert.match(await review(page).innerText(), new RegExp(`${name("Luiza Rocha")}\\s+${things.forum.name}`));
  assert.equal(await entitled(id, things.forum.id), false, "the review saves nothing");
  await accessible(page, "review");
  await capture(page, "review");
  await review(page).getByRole("button", { name: `Dar acesso a ${name("Luiza Rocha")}` }).click();
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  await review(page).getByText("1 pessoa ganhou acesso").waitFor();
  const tone = (text: RegExp) => review(page).locator(".impact-side", { hasText: text })
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.notEqual(await tone(/0 pessoas per(dem|deram) acesso/), "rgb(250, 238, 212)", "nobody losing access is not a warning");
  await accessible(page, "saved change");
  await review(page).getByRole("button", { name: "Fechar" }).click();
  assert.equal(await entitled(id, things.forum.id), true);
  await row(page, things.forum.name).getByText(`Grupo ${things.group.name}`).waitFor();

  // Manual grant.
  await page.getByRole("button", { name: "Conceder acesso manual" }).click();
  await page.getByText("não muda os grupos de membros").waitFor();
  await page.getByLabel("Recurso").selectOption({ label: things.lab.name });
  await capture(page, "grant-form");
  await page.getByRole("button", { name: "Revisar impacto" }).last().click();
  await review(page).getByRole("button", { name: `Dar acesso a ${name("Luiza Rocha")}` }).click();
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  await row(page, things.lab.name).getByText("Concessão manual").first().waitFor();
  assert.equal(await entitled(id, things.lab.id), true);
  await review(page).getByRole("button", { name: "Fechar" }).click();
  await page.getByText(`deu acesso manual a ${things.lab.name} para ${name("Luiza Rocha")}`).waitFor();
  await capture(page, "member-detail");

  // Removal of the direct grant and of the membership.
  await page.getByRole("button", { name: `Remover concessão manual de ${things.lab.name}` }).click();
  await review(page).getByRole("button", { name: `Remover acesso de ${name("Luiza Rocha")}` }).click();
  await review(page).getByText("podem levar até 60 minutos").waitFor();
  assert.equal(await entitled(id, things.lab.id), false);
  await review(page).getByRole("button", { name: "Fechar" }).click();
  await page.getByRole("button", { name: `Remover do grupo ${things.group.name}` }).click();
  await review(page).getByRole("button", { name: `Remover acesso de ${name("Luiza Rocha")}` }).click();
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  assert.equal(await entitled(id, things.forum.id), false);

  // Edit, then delete with a confirmation that returns focus when cancelled.
  await page.getByLabel("Nome", { exact: true }).fill(name("Luiza Reis"));
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await page.getByText("Alterações salvas.").waitFor();
  await page.getByRole("heading", { level: 1, name: name("Luiza Reis") }).waitFor();
  const remove = page.getByRole("button", { name: "Excluir conta" });
  await remove.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await accessible(page, "delete dialog");
  await page.screenshot({ path: shots ? join(shots, "delete-dialog-1280.png") : undefined });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.textContent === "Excluir conta");
  await remove.click();
  await dialog.getByRole("button", { name: "Excluir conta" }).click();
  await page.getByText("Conta excluída.").waitFor();
  await assert.rejects(domain.identity.get(domain.seeded, id));
});

test("a community_admin sees no owner data", async () => {
  const page = pages.admin;
  await domain.access.addMember(domain.seeded, things.group.id, people.owner.id);
  await visit(page, `/admin/members?q=${tag}`);
  await row(page, people.ana.email).waitFor();
  assert.ok(!(await page.content()).includes(people.owner.email));
  assert.equal(await page.getByLabel("Papel administrativo").locator("option", { hasText: "Proprietário" }).count(), 0);
  await visit(page, `/admin/members?q=${encodeURIComponent(people.owner.email)}`);
  await page.getByText("Nenhuma conta corresponde").waitFor();
  await visit(page, `/admin/members/${people.owner.id}`);
  await page.getByRole("heading", { name: "Conta não encontrada" }).waitFor();

  // Removing the group's forum access would also affect the owner, who is only counted.
  await visit(page, `/admin/members/${people.ana.id}`);
  assert.ok(!(await page.content()).includes(people.owner.name));
  await page.getByRole("button", { name: `Remover do grupo ${things.group.name}` }).click();
  await review(page).getByRole("button", { name: `Remover acesso de ${people.ana.name}` }).waitFor();
  assert.ok(!(await review(page).innerText()).includes(people.owner.name));
});

test("conflicts, a lost connection, an expired session, and a lost role are explained", async () => {
  const page = pages.admin;
  await visit(page, `/admin/members/${people.ana.id}`);
  const grant = async () => {
    await page.getByRole("button", { name: "Conceder acesso manual" }).click();
    await page.getByLabel("Recurso").selectOption({ label: things.lab.name });
    await page.getByRole("button", { name: "Revisar impacto" }).last().click();
  };
  await grant();
  const confirm = review(page).getByRole("button", { name: `Dar acesso a ${people.ana.name}` });
  await confirm.waitFor();

  await page.route("**/admin/members/**", (route) => route.request().method() === "POST" ? route.abort() : route.fallback());
  await confirm.click();
  await page.getByText("Não sabemos se a mudança foi salva").waitFor();
  await page.unroute("**/admin/members/**");

  const taken = await domain.access.createGrant(domain.seeded, { resourceId: things.lab.id, userId: people.ana.id });
  await confirm.click();
  await page.getByText("Este acesso já foi concedido.").waitFor();
  assert.equal(await confirm.count(), 0, "a conflicting change cannot be confirmed again");
  await accessible(page, "conflict");
  await capture(page, "conflict");
  await page.getByRole("button", { name: "Recarregar" }).click();
  await row(page, things.lab.name).getByText("Concessão manual").first().waitFor();
  await domain.access.removeGrant(domain.seeded, taken.value!.id);

  await visit(page, `/admin/members/${people.ana.id}`);
  const current = await latestSession(people.admin.id);
  const signedInAt = new Date();
  await domain.db.update(sessions).set({ createdAt: new Date(Date.now() - 13 * 3_600_000) }).where(eq(sessions.id, current));
  await grant();
  await page.getByText("Sua sessão expirou.").waitFor();
  assert.equal(await page.getByRole("link", { name: "Entrar novamente" }).getAttribute("href"),
    `/sso/sign-in?return_to=${encodeURIComponent(`/admin/members/${people.ana.id}`)}`);
  await capture(page, "session-expired");
  await domain.db.update(sessions).set({ createdAt: signedInAt }).where(eq(sessions.id, current));

  await visit(page, `/admin/members/${people.ana.id}`);
  await domain.identity.edit(domain.seeded, people.admin.id, { group: "member" });
  await grant();
  await page.getByRole("heading", { name: "Você não tem acesso à administração" }).waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes(people.ana.email), "the content is replaced");
  await domain.identity.edit(domain.seeded, people.admin.id, { group: "community_admin" });
});

test("a Server Action sent directly with another session changes nothing", async () => {
  const page = pages.owner;
  await visit(page, `/admin/members/${people.ana.id}`);
  await page.getByRole("button", { name: "Conceder acesso manual" }).click();
  await page.getByLabel("Recurso").selectOption({ label: things.lab.name });
  await page.getByRole("button", { name: "Revisar impacto" }).last().click();
  const confirm = review(page).getByRole("button", { name: `Dar acesso a ${people.ana.name}` });
  await confirm.waitFor();
  // Capture the real request that saves the grant and stop it before it reaches Porto.
  let captured: { url: string; headers: Record<string, string>; body: string } | undefined;
  await page.route("**/admin/members/**", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    captured = { url: request.url(), headers: await request.allHeaders(), body: request.postData()! };
    return route.abort();
  });
  await confirm.click();
  await page.getByText("Não sabemos se a mudança foi salva").waitFor();
  await page.unroute("**/admin/members/**");
  assert.ok(captured?.headers["next-action"], "the request names a Server Action");

  const replay = async (context: BrowserContext) => {
    const headers = Object.fromEntries(Object.entries(captured!.headers)
      .filter(([header]) => !header.startsWith(":") && !["cookie", "content-length", "host"].includes(header)));
    const response = await context.request.post(captured!.url, { headers, data: captured!.body, maxRedirects: 0 });
    return response.text();
  };
  assert.match(await replay(pages.member.context()), /"reason":"forbidden"/);
  assert.match(await replay((await domain.chromium.session()).page.context()), /"reason":"signed_out"/);
  assert.equal(await entitled(people.ana.id, things.lab.id), false);
  // The same bytes do work for an administrator, so the refusals above are about the session.
  assert.match(await replay(page.context()), /"status":"ok"/);
  assert.equal(await entitled(people.ana.id, things.lab.id), true);
  const [grant] = await domain.access.listGrants(domain.seeded, { userId: people.ana.id });
  await domain.access.removeGrant(domain.seeded, grant.id);
});

test("access can be explained and given with only a keyboard", async () => {
  const page = pages.owner;
  await visit(page, `/admin/members?q=${encodeURIComponent(people.ana.email)}`);
  await tabTo(page, page.getByRole("link", { name: people.ana.name }));
  await page.keyboard.press("Enter");
  await row(page, things.lab.name).getByText("Requer uma concessão manual").waitFor();
  await page.waitForLoadState("networkidle");
  await tabTo(page, page.getByRole("button", { name: "Conceder acesso manual" }));
  await page.keyboard.press("Enter");
  await chooseByKeyboard(page, page.getByLabel("Recurso"), things.lab.name);
  await tabTo(page, page.getByRole("button", { name: "Revisar impacto" }).last());
  await page.keyboard.press("Enter");
  const confirm = review(page).getByRole("button", { name: `Dar acesso a ${people.ana.name}` });
  await tabTo(page, confirm);
  await page.keyboard.press("Enter");
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  assert.equal(await entitled(people.ana.id, things.lab.id), true);
  await tabTo(page, review(page).getByRole("button", { name: "Fechar" }));
  await page.keyboard.press("Enter");
  // The grant form closes once saved, so focus returns to the control that opened it.
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Conceder acesso manual");
});

test("at 360 px the navigation collapses and no task needs sideways scrolling", async () => {
  const page = pages.owner;
  await page.setViewportSize({ width: 360, height: 740 });
  await visit(page, `/admin/members?q=${encodeURIComponent(people.caio.email)}`);
  const menu = page.getByRole("button", { name: "Menu" });
  const membersLink = page.getByRole("navigation", { name: "Administração" }).getByRole("link", { name: "Membros" });
  assert.equal(await membersLink.isVisible(), false);
  await menu.click();
  await membersLink.waitFor();
  assert.equal(await menu.getAttribute("aria-expanded"), "true");
  await accessible(page, "open menu at 360");
  await page.keyboard.press("Escape");
  await membersLink.waitFor({ state: "hidden" });
  await noSidewaysScroll(page, "list");
  await accessible(page, "list at 360");

  await page.getByRole("link", { name: people.caio.name }).click();
  await page.getByRole("button", { name: "Conceder acesso manual" }).click();
  await page.getByLabel("Recurso").selectOption({ label: things.lab.name });
  await page.getByRole("button", { name: "Revisar impacto" }).last().click();
  await review(page).getByRole("button", { name: `Dar acesso a ${people.caio.name}` }).click();
  await review(page).getByRole("heading", { name: "Mudança salva" }).waitFor();
  await noSidewaysScroll(page, "detail");
  await accessible(page, "detail at 360");
  assert.equal(await entitled(people.caio.id, things.lab.id), true);
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("at 360 px the filters wait behind a button, which says how many are in use", async () => {
  const page = pages.owner;
  const role = page.getByLabel("Papel administrativo");
  const more = page.getByRole("button", { name: /^Mais filtros/ });
  await visit(page, "/admin/members");
  assert.equal(await more.isVisible(), false, "a computer shows every filter");
  assert.equal(await role.isVisible(), true);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByLabel("Buscar por nome ou e-mail").waitFor();
  assert.equal(await role.isVisible(), false);
  const top = await page.locator("table.people tbody tr").first().evaluate((element) => element.getBoundingClientRect().top + scrollY);
  assert.ok(top < 740, `the list starts at ${top} px, past the first screen`);
  assert.equal(await more.getAttribute("aria-expanded"), "false");
  await accessible(page, "closed filters at 360");
  await more.click();
  assert.equal(await more.getAttribute("aria-expanded"), "true");
  await role.selectOption("community_admin");
  await noSidewaysScroll(page, "open filters");
  await accessible(page, "open filters at 360");
  await capture(page, "members-filters-open");
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.waitForURL((url) => url.searchParams.get("group") === "community_admin");
  await page.getByRole("button", { name: "Mais filtros (1)" }).waitFor();
  await role.waitFor({ state: "hidden" });
  await page.getByRole("link", { name: "Limpar filtros" }).waitFor();
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("at 360 px each person takes a few lines, and a notice about a change shows once", async () => {
  const page = pages.owner;
  await page.setViewportSize({ width: 360, height: 740 });
  await visit(page, "/admin/members?q=Pagina&group=member");
  await page.getByText("50 contas nesta página").waitFor();
  const heights = await page.locator("tbody tr").evaluateAll((rows) => rows.map((element) => element.getBoundingClientRect().height));
  assert.ok(Math.max(...heights) <= 130, `a row is ${Math.max(...heights)} px tall`);
  const first = await page.locator("tbody tr").first().innerText();
  const label = await page.locator("tbody tr").first().locator("td").last()
    .evaluate((element) => getComputedStyle(element, "::before").content);
  assert.match(label, /attr|Segundo fator/, "a value keeps its visible label");
  assert.ok(!first.includes("Nenhum"), "an empty role or group list is left out");
  await capture(page, "members-compact");
  await page.setViewportSize({ width: 1280, height: 720 });

  await visit(page, "/admin/members/new");
  await page.getByLabel("E-mail").fill(email("vera"));
  await page.getByRole("button", { name: "Enviar convite" }).click();
  const notice = page.getByText("Convite enviado.");
  await notice.waitFor();
  await page.waitForURL((url) => !url.searchParams.has("invited"));
  assert.ok(await notice.isVisible(), "the notice stays until something else happens");
  await page.reload();
  await row(page, email("vera")).waitFor();
  assert.equal(await notice.count(), 0);
});

test("the overview and the list are accessible, and signing out ends the session", async () => {
  const page = pages.admin;
  await visit(page, "/admin");
  await accessible(page, "overview");
  await capture(page, "overview");
  await visit(page, `/admin/members?q=${tag}&group=member&memberGroupId=${things.group.id}`);
  await accessible(page, "list");
  await visit(page, "/admin/members");
  await capture(page, "members");
  assert.deepEqual(domain.errors, [], "errors on the console");
  // The development server draws its own indicator over the bottom-left corner.
  await page.addStyleTag({ content: "nextjs-portal{display:none}" });
  await page.getByRole("button", { name: "Sair" }).click();
  await page.waitForURL(/\/sso\/sign-in/);
  await visit(page, "/admin");
  assert.equal(new URL(page.url()).pathname, "/sso/sign-in");
});
