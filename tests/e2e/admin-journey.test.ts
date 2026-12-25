// Spec 008, acceptance criteria 1, 2 and 7 as one journey. Each run gets an empty installation, and every step
// goes through a browser: the panel, Porto's sign-in screens, and the reference application. No domain module,
// database or REST call takes part. Set PORTO_TEST_SHOTS to a directory to keep screenshots.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createRemoteJWKSet } from "jose";
import type { Locator, Page } from "playwright";
import { createRelyingParty, relyingPartyServer } from "../../scripts/reference-relying-party.mjs";
import { startPorto } from "../functional/server";
import { chooseByKeyboard, mailTo, noSidewaysScroll, shots, tabTo } from "./admin-support";
import { launchChromium, nextCode } from "./support";
import { fromDevServer } from "./page-errors";

/** How someone operates the screens: with a mouse, or with nothing but the keyboard. */
function hands(keyboard: boolean) {
  const press = async (page: Page, target: Locator, key: string) => {
    await tabTo(page, target);
    await page.keyboard.press(key);
  };
  return {
    activate: (page: Page, target: Locator) => keyboard ? press(page, target, "Enter") : target.click(),
    check: (page: Page, target: Locator) => keyboard ? press(page, target, "Space") : target.check(),
    async type(page: Page, target: Locator, text: string) {
      if (!keyboard) return target.fill(text);
      await tabTo(page, target);
      await page.keyboard.type(text);
    },
    async choose(page: Page, select: Locator, label: string) {
      if (keyboard) await chooseByKeyboard(page, select, label);
      else await select.selectOption({ label });
    },
  };
}

const settled = (page: Page) => page.waitForLoadState("networkidle"); // The forms are client components.

async function journey(width: number, keyboard: boolean) {
  const { activate, check, type, choose } = hands(keyboard);
  const porto = await startPorto();
  const chromium = await launchChromium();
  let applications: Awaited<ReturnType<typeof relyingPartyServer>> | undefined;
  const errors: string[] = [];
  try {
    const environment = porto.testEnvironment;
    const origin = environment.PORTO_TEST_ORIGIN;
    // The harness allows exactly these sign-out addresses, so the application listens where they point.
    const receiver = new URL(environment.PORTO_TEST_RECEIVER_URL);
    applications = await relyingPartyServer({
      key: readFileSync(environment.PORTO_TEST_TLS_KEY), cert: readFileSync(environment.PORTO_TEST_TLS_CERT),
    }, { port: Number(receiver.port) });
    const forum = applications.add("forum", "ok", { logoutPath: "/first", scope: "openid entitlements" });
    const home = `${forum.origin}/${forum.name}/`;

    const resource = { name: "Laboratório de Git", key: "lab-git" };
    const groupName = "Oficina";
    const appName = "Fórum Discourse";
    const member = { name: "Ana Lima", email: "ana@example.test", password: randomBytes(18).toString("base64url") };

    const open = async () => {
      const { page, counter } = await chromium.session();
      await page.setViewportSize({ width, height: width < 640 ? 740 : 900 });
      page.on("pageerror", (error) => {
        if (!fromDevServer(error.message)) errors.push(`${new URL(page.url()).pathname}: ${error.message}`);
      });
      return { page, counter };
    };
    const { page: owner } = await open();
    const screen = async (name: string) => {
      await noSidewaysScroll(owner, `${name} at ${width}`);
      if (shots) await owner.screenshot({ path: join(shots, `journey-${name}-${width}.png`), fullPage: true, caret: "initial", style: "nextjs-portal{display:none}" });
    };

    const signIn = async (page: Page, account: { email: string; password: string }) => {
      await page.waitForURL((url) => url.pathname === "/sso/sign-in");
      await settled(page);
      await type(page, page.getByLabel("E-mail"), account.email);
      await type(page, page.getByLabel("Senha", { exact: true }), account.password);
      await activate(page, page.getByRole("button", { name: "Entrar", exact: true }));
    };

    /** Through the sidebar, which below 1024 px is behind "Menu". */
    const navigate = async (label: string) => {
      const menu = owner.getByRole("button", { name: "Menu" });
      if (await menu.isVisible()) await activate(owner, menu);
      await activate(owner, owner.getByRole("navigation", { name: "Administração" }).getByRole("link", { name: label }));
      await owner.getByRole("heading", { level: 1, name: label }).waitFor();
      await settled(owner);
    };
    const heading = async (name: string) => {
      await owner.getByRole("heading", { level: 1, name }).waitFor();
      await settled(owner);
    };
    const steps = () => owner.getByRole("region", { name: "Configure sua comunidade" });
    const stepStates = async () => (await steps().getByRole("listitem").allInnerTexts())
      .map((item) => item.replace(/\s+/g, " ").replace(" :", ":").trim().split(":")[0]);
    /** Opens the overview and follows the step it says is still missing. */
    const followStep = async (label: string) => {
      await navigate("Visão geral");
      await activate(owner, steps().getByRole("link", { name: label }));
    };
    const review = owner.getByRole("region", { name: /Revisar impacto|Mudança salva/ });
    const confirm = async (button: string) => {
      await activate(owner, review.getByRole("button", { name: button }));
      await review.getByRole("heading", { name: "Mudança salva" }).waitFor();
    };

    // The owner signs in and sets up the second factor on Porto's own screens.
    await owner.goto(`${origin}/admin`);
    await signIn(owner, { email: environment.PORTO_TEST_OWNER_EMAIL, password: environment.PORTO_TEST_OWNER_PASSWORD });
    await owner.waitForURL((url) => url.pathname === "/sso/mfa/setup");
    await settled(owner);
    const secret = (await owner.locator("[translate=no]").innerText()).replace(/\s/g, "");
    await type(owner, owner.getByLabel("Código de 6 números"), await nextCode(secret));
    await activate(owner, owner.getByRole("button", { name: "Ativar segundo fator" }));
    await owner.getByRole("list", { name: "Códigos de recuperação" }).waitFor();
    await check(owner, owner.getByLabel("Guardei os códigos em um lugar seguro"));
    await activate(owner, owner.getByRole("button", { name: "Continuar" }));
    await owner.waitForURL(`${origin}/admin`);
    await heading("Visão geral");
    assert.deepEqual(await stepStates(), ["Falta", "Falta", "Falta", "Falta"]);
    await screen("start");

    // Step 1: the resource.
    await activate(owner, steps().getByRole("link", { name: "Criar um recurso" }));
    await heading("Criar recurso");
    await type(owner, owner.getByLabel("Nome", { exact: true }), resource.name);
    await type(owner, owner.getByLabel("Identificador"), resource.key);
    await type(owner, owner.getByLabel("Endereço (opcional)"), `${home}protected`);
    await activate(owner, owner.getByRole("button", { name: "Criar recurso" }));
    await owner.getByText("Recurso criado.").waitFor();

    // Step 2: the application, linked to the resource. Its secret is copied into it, as an operator would.
    await followStep("Conectar um aplicativo");
    await heading("Aplicativos");
    await activate(owner, owner.getByRole("link", { name: "Registrar aplicativo", exact: true }));
    await heading("Registrar aplicativo");
    await type(owner, owner.getByLabel("Nome", { exact: true }), appName);
    await type(owner, owner.getByLabel("Endereços de retorno", { exact: true }), forum.redirectUri);
    await type(owner, owner.getByLabel("Endereço que recebe o aviso de saída"), forum.logoutUri);
    await check(owner, owner.getByRole("checkbox", { name: resource.name }));
    await owner.getByText(`Este aplicativo recebe: identificador da conta, identificador da sessão e acesso a ${resource.name}.`).waitFor();
    await activate(owner, owner.getByRole("button", { name: "Registrar aplicativo" }));
    const once = owner.getByRole("region", { name: "Guarde o segredo agora" });
    await once.waitFor();
    await owner.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    const clientId = await once.locator("code").first().innerText();
    await activate(owner, once.getByRole("button", { name: "Copiar segredo" }));
    await once.getByText("Copiado.").waitFor();
    const clientSecret = await owner.evaluate(() => navigator.clipboard.readText());
    await owner.evaluate(() => navigator.clipboard.writeText(""));
    const metadata = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
    const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
    Object.assign(forum, { issuer: origin, metadata, keys, clientId, clientSecret, requiredEntitlement: resource.key });
    forum.party = createRelyingParty({ issuer: origin, clientId, keys });
    await activate(owner, once.getByRole("button", { name: "Já guardei, ocultar o segredo" }));
    await once.waitFor({ state: "detached" });

    // Step 3: the member is invited, and creates the account from the emailed link.
    await followStep("Adicionar um membro");
    await heading("Adicionar pessoa");
    await type(owner, owner.getByLabel("E-mail"), member.email);
    await activate(owner, owner.getByRole("button", { name: "Enviar convite" }));
    await owner.getByText("Convite enviado.").waitFor();
    await settled(owner);
    await screen("invited");
    await navigate("Visão geral");
    assert.deepEqual(await stepStates(), ["Feito", "Feito", "Falta", "Falta"], "an invitation is not yet a member");
    await owner.getByRole("link", { name: "1 convite pendente" }).waitFor();

    // The invited person, in a browser of their own.
    const [invitation] = await mailTo(environment.PORTO_TEST_OUTBOX_DIR, member.email);
    const { page: invited } = await open();
    await invited.goto(/https?:\/\/\S+\/invite\?token=[0-9a-f]{64}/.exec(invitation.text)![0]);
    await settled(invited);
    await type(invited, invited.getByLabel("Nome"), member.name);
    await type(invited, invited.getByLabel("Senha", { exact: true }), member.password);
    await activate(invited, invited.getByRole("button", { name: "Criar minha conta" }));
    await invited.getByRole("heading", { name: "Sua conta está pronta" }).waitFor();

    // Step 4: a group that includes the resource.
    await followStep("Dar acesso a um recurso");
    await heading("Grupos e recursos");
    await activate(owner, owner.getByRole("link", { name: "Criar grupo de membros" }));
    await heading("Criar grupo de membros");
    await type(owner, owner.getByLabel("Nome", { exact: true }), groupName);
    await activate(owner, owner.getByRole("button", { name: "Criar grupo de membros" }));
    await owner.getByText("Grupo de membros criado.").waitFor();
    await settled(owner);
    await activate(owner, owner.getByRole("button", { name: `Não incluído: ${resource.name} no grupo ${groupName}` }));
    await review.getByText("Ninguém ganha nem perde acesso com esta mudança.").waitFor();
    await confirm("Salvar concessão");
    await screen("included");
    await navigate("Visão geral");
    assert.deepEqual(await stepStates(), ["Feito", "Feito", "Feito", "Falta"], "nobody has access through an empty group");

    // The member arrives from the application, before being in the group.
    const visitor = await open();
    const app = visitor.page;
    const enter = async () => {
      await app.goto(home);
      await activate(app, app.getByRole("link", { name: "Entrar" }));
      await app.waitForLoadState("networkidle");
      if (new URL(app.url()).pathname === "/sso/sign-in") await signIn(app, member);
      await app.waitForURL(home);
    };
    /** Follows the application's own link to its protected page. */
    const openProtected = async () => {
      await app.goto(home);
      const [response] = await Promise.all([
        app.waitForResponse(`${home}protected`),
        activate(app, app.getByRole("link", { name: "Área protegida" })),
      ]);
      await app.waitForLoadState("load");
      return { status: response.status(), text: await app.locator("body").innerText() };
    };
    await enter();
    const refused = await openProtected();
    assert.equal(refused.status, 403, "without access");
    assert.doesNotMatch(refused.text, /Conteúdo exclusivo/);

    // The member detail says why, and what unlocks it (criterion 2).
    await navigate("Membros");
    await activate(owner, owner.getByRole("link", { name: member.name }));
    await heading(member.name);
    const memberPath = new URL(owner.url()).pathname;
    const access = owner.getByRole("row").filter({ hasText: resource.name });
    assert.match((await access.innerText()).replace(/\s+/g, " "),
      new RegExp(`Bloqueado.*Requer o grupo ${groupName} ou uma concessão manual`));
    await screen("blocked");

    await choose(owner, owner.getByLabel("Adicionar ao grupo"), groupName);
    await activate(owner, owner.getByRole("button", { name: "Revisar impacto" }));
    await review.getByText("1 pessoa ganha acesso").waitFor();
    await confirm(`Dar acesso a ${member.name}`);
    await activate(owner, review.getByRole("button", { name: "Fechar" }));
    await access.getByText("Liberado").waitFor();
    assert.match(await access.innerText(), new RegExp(`Grupo ${groupName}`));
    assert.equal(new URL(owner.url()).pathname, memberPath);
    await screen("granted");
    await navigate("Visão geral");
    assert.equal(await steps().count(), 0, "every step is done");
    await navigate("Membros");
    await activate(owner, owner.getByRole("link", { name: member.name }));
    await heading(member.name);

    await enter();
    assert.equal(visitor.counter.prompts, 1, "the Porto session is still open");
    const admitted = await openProtected();
    assert.equal(admitted.status, 200, "with access");
    assert.match(admitted.text, /Conteúdo exclusivo/);

    // Removing the access: the application is told, and signing in again does not bring the content back.
    forum.answers.length = 0;
    await activate(owner, owner.getByRole("button", { name: `Remover do grupo ${groupName}` }));
    await confirm(`Remover acesso de ${member.name}`);
    await review.getByText("podem levar até 60 minutos").waitFor();
    for (let waited = 0; !forum.answers.length; waited += 100) {
      assert.ok(waited < 20_000, "the application was not told about the removal");
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.deepEqual(forum.answers, [204]);
    assert.equal((await openProtected()).status, 401, "the application ended its session");

    await enter();
    const again = await openProtected();
    assert.equal(again.status, 403, "a new sign-in after the removal");
    assert.doesNotMatch(again.text, /Conteúdo exclusivo/);
    // Also from a browser that has never signed in.
    const fresh = await open();
    await fresh.page.goto(home);
    await activate(fresh.page, fresh.page.getByRole("link", { name: "Entrar" }));
    await signIn(fresh.page, member);
    await fresh.page.waitForURL(home);
    const response = await fresh.page.goto(`${home}protected`);
    assert.equal(response?.status(), 403);

    assert.deepEqual(errors, [], "errors in the pages");
  } catch (error) {
    console.log(`# evidence of the ${width} px run kept in ${await porto.keepEvidence()}`);
    throw error;
  } finally {
    applications?.close();
    await chromium.close();
    await porto.stop();
  }
}

test("an owner sets up an installation and gives access using only the panel, at 1440 px", { timeout: 600_000 },
  () => journey(1440, false));

test("the same journey at 360 px with only the keyboard", { timeout: 600_000 }, () => journey(360, true));
