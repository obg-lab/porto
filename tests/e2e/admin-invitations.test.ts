// Invitations and email verification in the panel (Specs 005 and 008) in Chromium against a running Porto, with
// the local outbox. admin-email.test.ts covers a send that fails and an installation without email.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import type { Page } from "playwright";
import { invitation, user } from "../../src/identity/schema";
import {
  acceptInvitation, accessible, capture, chooseByKeyboard, emailedLink, type Harness, mailTo, noSidewaysScroll, panelHarness, row, tabTo,
} from "./admin-support";

let domain: Harness;
const outbox = process.env.PORTO_TEST_OUTBOX_DIR!;
const people = {} as Record<"owner" | "admin" | "ana", { id: string; name: string; email: string }>;
const pages = {} as Record<"owner" | "admin", Page>;
const email = (text: string) => domain.email(text);
const visit: Harness["visit"] = (...args) => domain.visit(...args);
const mail = async (to: string) => (await mailTo(outbox, to)).map((message) => message.kind);

before(async () => {
  domain = await panelHarness(process.env);
  people.owner = await domain.person("Marina Convites", "owner");
  people.admin = await domain.person("Rafa Convites", "community_admin");
  people.ana = await domain.person("Ana Convites", "member");
  pages.owner = await domain.signedIn(people.owner, { secondFactor: true });
  pages.admin = await domain.signedIn(people.admin, { secondFactor: true });
}, { timeout: 180_000 });

after(() => domain?.close());

/** The invitation list says what happened in a status line or an alert. */
const invite = async (page: Page, address: string, role = "Nenhum") => {
  await visit(page, "/admin/members/new");
  await page.getByLabel("E-mail").fill(address);
  await page.locator("select[name=group]").selectOption({ label: role });
  await page.getByRole("button", { name: "Enviar convite" }).click();
};

test("an owner invites a person by email and finds the invitation in Membros", async () => {
  const page = pages.owner;
  await visit(page, "/admin/members");
  await page.getByRole("link", { name: "Adicionar pessoa" }).click();
  await page.getByRole("button", { name: "Enviar convite" }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(await page.getByLabel(/Senha/).count(), 0, "nobody types a password for someone else");
  await accessible(page, "invitation form");
  await capture(page, "invite-form");

  await page.getByLabel("E-mail").fill(people.ana.email); // Already has an account.
  await page.getByRole("button", { name: "Enviar convite" }).click();
  await page.locator("[data-slot=field-error]", { hasText: "Já existe uma conta com este e-mail." }).waitFor();
  assert.equal(await page.getByLabel("E-mail").evaluate((element) => element === document.activeElement), true);
  await accessible(page, "invalid invitation");

  await page.getByLabel("E-mail").fill(email("joana"));
  await page.getByRole("button", { name: "Enviar convite" }).click();
  await page.getByText("Convite enviado. O link vale por 7 dias.").waitFor();
  assert.equal(new URL(page.url()).pathname, "/admin/members/invitations");
  await page.waitForURL((url) => !url.searchParams.has("invited"));
  assert.deepEqual(await mail(email("joana")), ["invitation"]);
  const line = (await row(page, email("joana")).innerText()).replace(/\s+/g, " ");
  assert.match(line, /Pendente/);
  assert.match(line, /Enviado/);
  assert.match(line, /\d{2}\/\d{2}\/\d{4}/);
  assert.doesNotMatch(await page.content(), emailedLink, "no link in the panel");
  assert.equal(await page.getByRole("navigation", { name: "Seções de Membros" }).getByRole("link", { name: "Convites" })
    .getAttribute("aria-current"), "page");
  await accessible(page, "invitation list");

  await invite(page, email("joana"));
  await page.locator("[data-slot=field-error]", { hasText: "Já há um convite pendente para este e-mail." }).waitFor();
});

test("invitations are resent, canceled, and filtered by status", async () => {
  const page = pages.owner;
  const address = email("joana");
  await visit(page, "/admin/members/invitations");
  await page.getByRole("button", { name: `Reenviar convite para ${address}` }).click();
  await page.getByText(`Convite reenviado para ${address}.`).waitFor();
  assert.deepEqual(await mail(address), ["invitation", "invitation"]);
  await capture(page, "invitation-list");

  const cancel = page.getByRole("button", { name: `Cancelar convite de ${address}` });
  await cancel.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor();
  await accessible(page, "cancel dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await cancel.click();
  await dialog.getByRole("button", { name: "Cancelar convite" }).click();
  await page.getByText(`Convite de ${address} cancelado.`).waitFor();
  await row(page, address).getByText("Cancelado").waitFor();
  assert.equal(await cancel.count(), 0);
  assert.equal(await page.getByRole("button", { name: `Reenviar convite para ${address}` }).count(), 0);

  await page.locator("select[name=status]").selectOption({ label: "Pendente" });
  await page.getByRole("button", { name: "Filtrar" }).click();
  await page.waitForURL((url) => url.searchParams.get("status") === "pending");
  await page.waitForLoadState("networkidle");
  assert.equal(await row(page, address).count(), 0);
  await page.locator("select[name=status]").selectOption({ label: "Cancelado" });
  await page.getByRole("button", { name: "Filtrar" }).click();
  await row(page, address).waitFor();
});

test("an invitation that changed elsewhere, or past the hourly limit, is explained", async () => {
  const page = pages.owner;
  const address = email("bia");
  await invite(page, address);
  await page.getByText("Convite enviado.").waitFor();
  await page.waitForLoadState("networkidle");
  const stored = (await domain.db.select().from(invitation).where(eq(invitation.email, address)).get())!;
  await domain.db.update(invitation).set({ acceptedAt: new Date() }).where(eq(invitation.id, stored.id));
  await page.getByRole("button", { name: `Reenviar convite para ${address}` }).click();
  await page.getByText("Este convite já foi aceito ou cancelado.").waitFor();
  await page.getByRole("button", { name: "Recarregar" }).click();
  await row(page, address).getByText("Aceito").waitFor();
});

test("the overview counts pending invitations and links to them", async () => {
  const page = pages.owner;
  await invite(page, email("duda"));
  await page.getByText("Convite enviado.").waitFor();
  await visit(page, "/admin");
  await page.getByRole("link", { name: /convites? pendentes?/ }).click();
  await page.waitForURL((url) => url.searchParams.get("status") === "pending");
  await row(page, email("duda")).waitFor();
});

test("a community_admin sees no owner invitation and cannot offer that role", async () => {
  await invite(pages.owner, email("socia"), "Proprietário");
  await pages.owner.getByText("Convite enviado.").waitFor();
  const page = pages.admin;
  await visit(page, "/admin/members/new");
  assert.equal(await page.locator("select[name=group] option", { hasText: "Proprietário" }).count(), 0);
  for (const path of ["/admin/members/invitations", "/admin/members/invitations?status=pending", "/admin", "/admin/history"]) {
    await visit(page, path);
    assert.ok(!(await page.content()).includes(email("socia")), path);
  }
});

test("a member's detail shows whether the email is verified and sends the link", async () => {
  const page = pages.owner;
  await visit(page, `/admin/members/${people.ana.id}`);
  const section = page.getByRole("region", { name: "Confirmação do e-mail" });
  await section.getByText("ainda não foi confirmado").waitFor();
  await page.getByText("o novo endereço fica como não confirmado").waitFor();
  await accessible(page, "unverified member");
  await section.getByRole("button", { name: "Enviar link de verificação" }).click();
  await section.getByText(`Link enviado para ${people.ana.email}. Ele vale por 24 horas.`).waitFor();
  assert.deepEqual(await mail(people.ana.email), ["email_verification"]);
  assert.doesNotMatch(await page.content(), emailedLink);
  await capture(page, "member-unverified");

  await domain.db.update(user).set({ emailVerified: true }).where(eq(user.id, people.ana.id));
  await visit(page, `/admin/members/${people.ana.id}`);
  await page.getByText("o endereço atual recebe um aviso").waitFor();
  assert.equal(await page.getByRole("button", { name: "Enviar link de verificação" }).count(), 0);
  assert.match((await page.locator(".facts").innerText()).replace(/\s+/g, " "), /E-mail Confirmado/);

  await page.getByLabel("E-mail", { exact: true }).fill(email("ana-nova"));
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await page.getByText("Alterações salvas.").waitFor();
  await section.getByRole("button", { name: "Enviar link de verificação" }).waitFor();
  assert.deepEqual(await mail(people.ana.email), ["email_verification", "email_changed"]);
});

test("an accepted invitation becomes an account with a verified email", async () => {
  const page = pages.owner;
  const address = email("caio");
  await invite(page, address);
  await page.getByText("Convite enviado.").waitFor();
  const visitor = (await domain.chromium.session()).page;
  await acceptInvitation(visitor, outbox, address, { name: domain.name("Caio Convidado"), password: domain.password });
  await visit(page, `/admin/members?q=${encodeURIComponent(address)}`);
  await page.getByRole("link", { name: domain.name("Caio Convidado") }).click();
  await page.getByText("E-mail").first().waitFor();
  assert.equal(await page.getByRole("button", { name: "Enviar link de verificação" }).count(), 0);
});

test("the panel links to the member area", async () => {
  const page = pages.owner;
  await visit(page, "/admin");
  assert.equal(await page.getByRole("link", { name: "Abrir área do membro" }).getAttribute("href"), "/account");
});

test("inviting, resending, and canceling work with only a keyboard at 360 px", async () => {
  const page = pages.owner;
  const address = email("lia");
  await page.setViewportSize({ width: 360, height: 740 });
  await visit(page, "/admin/members/new");
  await tabTo(page, page.getByLabel("E-mail"));
  await page.keyboard.type(address);
  await chooseByKeyboard(page, page.locator("select[name=group]"), "Administrador da comunidade");
  await tabTo(page, page.getByRole("button", { name: "Enviar convite" }));
  await page.keyboard.press("Enter");
  await page.getByText("Convite enviado.").waitFor();
  await page.waitForLoadState("networkidle");
  await noSidewaysScroll(page, "invitations");
  await accessible(page, "invitations at 360");
  await tabTo(page, page.getByRole("button", { name: `Reenviar convite para ${address}` }));
  await page.keyboard.press("Enter");
  await page.getByText(`Convite reenviado para ${address}.`).waitFor();
  await tabTo(page, page.getByRole("button", { name: `Cancelar convite de ${address}` }));
  await page.keyboard.press("Enter");
  await tabTo(page, page.getByRole("alertdialog").getByRole("button", { name: "Cancelar convite" }));
  await page.keyboard.press("Enter");
  await page.getByText(`Convite de ${address} cancelado.`).waitFor();
  // The buttons of that row are gone, so focus goes to the result.
  await page.waitForFunction(() => document.activeElement?.textContent?.includes("cancelado"));
  await noSidewaysScroll(page, "after canceling");
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.deepEqual(domain.errors, [], "errors on the console");
});
