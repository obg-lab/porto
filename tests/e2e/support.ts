// Browser and process helpers for the end-to-end tests. Nothing here prints passwords, tokens or cookies.
import { once } from "node:events";
import { createServer } from "node:net";
import { chromium, type Page, type Response as PageResponse } from "playwright";
import { base32Decode, totp } from "../../src/mfa/totp";

export async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

export async function launchChromium() {
  const browser = await chromium.launch();
  return {
    close: () => browser.close(),
    /** An isolated browser session that counts how often Porto asks for credentials. */
    async session() {
      // The relying party's certificate is self-signed; Porto itself verifies it on the back channel.
      const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: "pt-BR" });
      context.setDefaultTimeout(90_000);
      const page = await context.newPage();
      const counter = { prompts: 0 };
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.method() === "GET"
          && new URL(request.url()).pathname === "/sso/sign-in") counter.prompts += 1;
      });
      return { page, counter };
    },
    /** The same browser session with JavaScript off, which leaves a streamed page at its loading state. */
    async still(signedIn: Page) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true, locale: "pt-BR", javaScriptEnabled: false, storageState: await signedIn.context().storageState(),
      });
      return context.newPage();
    },
  };
}

/**
 * Follows what starts sign-in and answers Porto's form if it appears. Ends on the page matching `done`.
 * The start page can match `done` too, so this waits for the next document to load, not for the address.
 */
export async function signInThrough(page: Page, start: () => Promise<unknown>, done: RegExp, credentials: { email: string; password: string }) {
  const statuses: string[] = []; // Without query strings: they carry codes and signatures.
  const record = (response: PageResponse) => {
    if (!response.request().isNavigationRequest()) return;
    const url = new URL(response.url());
    statuses.push(`${response.status()} ${url.origin}${url.pathname}`);
  };
  page.on("response", record);
  try {
    const loaded = page.waitForEvent("load");
    await Promise.all([loaded, start()]);
    if (new URL(page.url()).pathname === "/sso/sign-in") {
      await page.waitForLoadState("networkidle"); // The form is a client component: wait for it to hydrate.
      await page.locator("input[name=email]").fill(credentials.email);
      await page.locator("input[name=password]").fill(credentials.password);
      await page.locator("button[type=submit]").click();
    }
    await page.waitForURL(done);
  } catch (error) {
    const reason = await page.locator("#reason").textContent({ timeout: 1000 }).catch(() => null) ?? "";
    throw new Error(`Sign-in did not finish. ${reason} Navigations: ${statuses.join(", ") || "none"}`, { cause: error });
  } finally {
    page.off("response", record);
  }
}

// Signing in to the panel through the real screens. A test whose subject is something else may still create the
// session with Porto's domain functions, which is faster.

/** The last time step used for each secret: Porto accepts a code once, and only one step ahead of now. */
const usedSteps = new Map<string, number>();

/** A code that Porto has not seen yet, waiting for the next 30 seconds only when it has to. */
export async function nextCode(secret: string) {
  const step = Math.max(Math.floor(Date.now() / 30_000), (usedSteps.get(secret) ?? 0) + 1);
  while (step > Math.floor(Date.now() / 30_000) + 1) await new Promise((done) => setTimeout(done, 500));
  usedSteps.set(secret, step);
  return totp(base32Decode(secret), step * 30_000);
}

/** Answers Porto's sign-in form, whichever mode opened it. */
export async function submitPassword(page: Page, credentials: { email: string; password: string }) {
  await page.waitForURL((url) => url.pathname === "/sso/sign-in");
  await page.waitForLoadState("networkidle"); // The form is a client component: wait for it to hydrate.
  await page.locator("input[name=email]").fill(credentials.email);
  await page.locator("input[name=password]").fill(credentials.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

/** On the setup screen: adds the shown key, confirms it, keeps the recovery codes, and continues. */
export async function setUpSecondFactor(page: Page) {
  await page.waitForURL((url) => url.pathname === "/sso/mfa/setup");
  await page.waitForLoadState("networkidle");
  const secret = (await page.locator("[translate=no]").innerText()).replace(/\s/g, "");
  await page.getByLabel("Código de 6 números").fill(await nextCode(secret));
  await page.getByRole("button", { name: "Ativar segundo fator" }).click();
  const list = page.getByRole("list", { name: "Códigos de recuperação" });
  await list.waitFor();
  const recoveryCodes = await list.getByRole("listitem").allInnerTexts();
  await page.getByLabel("Guardei os códigos em um lugar seguro").check();
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.waitForURL((url) => url.pathname !== "/sso/mfa/setup");
  return { secret, recoveryCodes };
}

export async function enterSecondFactor(page: Page, proof: { secret: string } | { recoveryCode: string }) {
  await page.waitForURL((url) => url.pathname === "/sso/second-factor");
  await page.waitForLoadState("networkidle");
  if ("recoveryCode" in proof) {
    await page.getByRole("button", { name: "Usar código de recuperação" }).click();
    await page.getByLabel("Código de recuperação").fill(proof.recoveryCode);
  } else {
    await page.getByLabel("Código de 6 números").fill(await nextCode(proof.secret));
  }
  await page.getByRole("button", { name: "Confirmar" }).click();
}

/**
 * Takes an administrator from signed out to a page of the panel. Without `secret` the account has no second
 * factor yet: it is set up on the way, and the new secret and recovery codes are returned.
 */
export async function signInToPanel(
  page: Page, origin: string, account: { email: string; password: string; secret?: string }, path = "/admin",
) {
  await page.goto(`${origin}${path}`);
  await submitPassword(page, account);
  const factor = account.secret ? { secret: account.secret, recoveryCodes: undefined } : await setUpSecondFactor(page);
  if (account.secret) await enterSecondFactor(page, { secret: account.secret });
  await page.waitForURL(`${origin}${path}`);
  await page.waitForLoadState("networkidle");
  return factor;
}
