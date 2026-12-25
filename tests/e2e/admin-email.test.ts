// The panel when email does not go out: a provider that fails, and an installation without email settings
// (Specs 005 and 008). Each needs its own Porto.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { startPorto } from "../functional/server";
import { accessible, capture, mailTo, panelHarness, row } from "./admin-support";

async function installation(email: "failing" | "unconfigured", run: (
  domain: Awaited<ReturnType<typeof panelHarness>>, page: Awaited<ReturnType<Awaited<ReturnType<typeof panelHarness>>["signedIn"]>>,
  outbox: string,
) => Promise<void>) {
  const porto = await startPorto({ email });
  let domain: Awaited<ReturnType<typeof panelHarness>> | undefined;
  try {
    domain = await panelHarness(porto.testEnvironment);
    const owner = await domain.person("Marina Email", "owner");
    await run(domain, await domain.signedIn(owner, { secondFactor: true }), porto.testEnvironment.PORTO_TEST_OUTBOX_DIR);
    assert.deepEqual(domain.errors, [], "errors on the console");
  } finally {
    await domain?.close();
    await porto.stop();
  }
}

test("a send that fails is said plainly and can be tried again", { timeout: 600_000 }, () =>
  installation("failing", async (domain, page, outbox) => {
    const address = domain.email("joana");
    await domain.visit(page, "/admin/members/new");
    await page.getByLabel("E-mail").fill(address);
    await page.getByRole("button", { name: "Enviar convite" }).click();
    await page.getByRole("alert").filter({ hasText: "O convite foi criado, mas o e-mail não saiu." }).waitFor();
    await row(page, address).getByText("Falhou").waitFor();
    await page.waitForLoadState("networkidle");
    await accessible(page, "failed invitation");
    await capture(page, "invitation-failed");

    const resend = page.getByRole("button", { name: `Reenviar convite para ${address}` });
    await resend.click();
    await page.getByRole("alert").filter({ hasText: `O e-mail para ${address} não saiu.` }).waitFor();

    const member = await domain.person("Ana Email", "member");
    await domain.visit(page, `/admin/members/${member.id}`);
    await page.getByRole("button", { name: "Enviar link de verificação" }).click();
    await page.getByRole("alert").filter({ hasText: "O e-mail não saiu." }).waitFor();

    await rm(outbox); // The provider is back.
    await domain.visit(page, "/admin/members/invitations");
    await resend.click();
    await page.getByText(`Convite reenviado para ${address}.`).waitFor();
    await row(page, address).getByText("Enviado").waitFor();
    assert.equal((await mailTo(outbox, address)).length, 1);
  }));

test("without email, the panel says what the operator must configure and can still add a person", { timeout: 600_000 }, () =>
  installation("unconfigured", async (domain, page) => {
    const address = domain.email("joana");
    await domain.visit(page, "/admin/members/new");
    await page.getByText("O envio de e-mail não está configurado").waitFor();
    await page.getByText("PORTO_EMAIL_PROVIDER").waitFor();
    assert.equal(await page.getByRole("button", { name: "Enviar convite" }).count(), 0);
    await accessible(page, "without email");
    await capture(page, "add-without-email");
    await page.getByLabel("Nome", { exact: true }).fill(domain.name("Joana"));
    await page.getByLabel("E-mail").fill(address);
    await page.getByLabel("Senha temporária", { exact: true }).fill(domain.password);
    await page.getByRole("button", { name: "Adicionar pessoa" }).click();
    await page.getByText("Pessoa adicionada.").waitFor();
    await page.getByText("O envio de e-mail não está configurado").waitFor();
    assert.equal(await page.getByRole("button", { name: "Enviar link de verificação" }).count(), 0);

    // An invitation made elsewhere can still be canceled, but not sent again.
    const { createInvitations } = await import("../../src/accounts/invitations");
    const invited = domain.email("bia");
    await createInvitations(domain.db).create(domain.seeded, { email: invited, group: "member" });
    await domain.visit(page, "/admin/members/invitations");
    await page.getByText("O envio de e-mail não está configurado").waitFor();
    await row(page, invited).getByText("Falhou").waitFor();
    assert.equal(await page.getByRole("button", { name: `Reenviar convite para ${invited}` }).count(), 0);
    await page.getByRole("button", { name: `Cancelar convite de ${invited}` }).waitFor();
    await domain.visit(page, "/admin/members/invitations?status=accepted");
    await page.getByText("Nenhum convite com esta situação.").waitFor();
    await accessible(page, "empty filtered invitations");
  }));
