// Browser and process helpers for the end-to-end tests. Nothing here prints passwords, tokens or cookies.
import { once } from "node:events";
import { createServer } from "node:net";
import { chromium, type Page, type Response as PageResponse } from "playwright";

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
