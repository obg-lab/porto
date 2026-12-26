// What the panel's browser tests share. Setup goes through the domain modules on the disposable database, which
// is faster; second-factor.test.ts and admin-journey.test.ts use the real second factor screens. Each person signs
// in through the real sign-in page, started by a client. Set PORTO_TEST_SHOTS to a directory to keep screenshots at four widths.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import axe from "axe-core";
import { desc, eq } from "drizzle-orm";
import type { Locator, Page } from "playwright";
import { createAccess } from "../../src/access/service";
import { openLocalDatabase } from "../../src/identity/database";
import { createFederation } from "../../src/identity/federation";
import { session as sessions } from "../../src/identity/federation-schema";
import { user } from "../../src/identity/schema";
import { createIdentity } from "../../src/identity/service";
import { createFactors } from "../../src/mfa/factors";
import { launchChromium, signInThrough } from "./support";
import { fromDevServer } from "./page-errors";

const callback = "https://app.example.test/callback";
export const shots = process.env.PORTO_TEST_SHOTS;

/** The messages in the local outbox to an address, oldest first. They hold live links: never print them. */
export async function mailTo(outboxDir: string, to: string) {
  const files = await readdir(outboxDir).catch(() => [] as string[]);
  const messages = await Promise.all(files.filter((file) => file.endsWith(".json")).sort()
    .map(async (file) => JSON.parse(await readFile(join(outboxDir, file), "utf8")) as { kind: string; to: string; text: string }));
  return messages.filter((message) => message.to === to);
}

export async function panelHarness(environment: Record<string, string | undefined>) {
  const setting = (name: `PORTO_TEST_${string}`) => {
    const value = environment[name];
    if (!value) throw new Error(`${name} is not set. Run the end-to-end tests with pnpm test:e2e.`);
    return value;
  };
  const origin = setting("PORTO_TEST_ORIGIN");
  const tag = randomUUID().slice(0, 6);
  const name = (text: string) => `${text} ${tag}`;
  const email = (text: string) => `${text}-${tag}@example.test`;
  const password = randomBytes(18).toString("base64url");
  // Only row contents and password hashes are written from here, so any key works.
  const config = { baseURL: origin, secret: randomBytes(32).toString("hex"), ttl: 900 };

  const db = await openLocalDatabase(setting("PORTO_TEST_DATABASE_URL"));
  const identity = createIdentity(db, config);
  const access = createAccess(db);
  const factors = createFactors(db, config.secret);
  const federation = createFederation(db, { ...config, logoutUrls: ["https://app.example.test/logout"] });
  const seeded = (await db.select({ id: user.id }).from(user).where(eq(user.email, setting("PORTO_TEST_OWNER_EMAIL"))).get())!.id;
  const chromium = await launchChromium();
  const errors: string[] = [];
  let client: Promise<string> | undefined;
  // Registered on the first sign-in, so a test can look at an installation without applications.
  const clientId = () => client ??= federation.register(seeded, {
    name: name("Fórum de teste"), redirectUris: [callback], allowedScopes: ["openid"],
    backchannelLogoutUri: "https://app.example.test/logout", postLogoutRedirectUris: [],
  }).then((registered) => (registered as { client_id: string }).client_id);

  async function person(text: string, group: "owner" | "community_admin" | "member") {
    return identity.create(seeded, { name: name(text), email: email(text.toLowerCase().replaceAll(" ", "-")), password, group });
  }

  const latestSession = async (userId: string) => (await db.select({ id: sessions.id }).from(sessions)
    .where(eq(sessions.userId, userId)).orderBy(desc(sessions.createdAt)).get())!.id;

  /** A browser signed in to Porto. Administrators then get a second factor that this session has completed. */
  async function signedIn(account: { id: string; email: string }, options: { secondFactor?: boolean } = {}) {
    const { page } = await chromium.session();
    // A React or runtime error fails the run: the development server reports both on the console.
    page.on("pageerror", (error) => {
      if (!fromDevServer(error.message)) errors.push(`${new URL(page.url()).pathname}: ${error.message}`);
    });
    page.on("console", (message) => {
      if (message.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(message.text())) {
        errors.push(`${new URL(page.url()).pathname}: ${message.text().slice(0, 4000)}`);
      }
    });
    await page.route("https://app.example.test/**", (route) => route.fulfill({ body: "aplicativo de teste" }));
    const query = new URLSearchParams({
      client_id: await clientId(), redirect_uri: callback, response_type: "code", scope: "openid", state: "state",
      nonce: "nonce", code_challenge: "a".repeat(43), code_challenge_method: "S256",
    });
    await signInThrough(page, () => page.goto(`${origin}/oauth/authorize?${query}`), /^https:\/\/app\.example\.test\//,
      { email: account.email, password });
    if (options.secondFactor) {
      await factors.enroll(account.id);
      await factors.markSession(await latestSession(account.id));
    }
    return page;
  }

  /** Signs in again with a new client, for a test that runs after the first one was removed. */
  function signedInWithClient(account: { id: string; email: string }) {
    client = undefined;
    return signedIn(account);
  }

  async function visit(page: Page, path: string) {
    const response = await page.goto(`${origin}${path}`);
    await page.waitForLoadState("networkidle"); // The controls are client components: wait for them to hydrate.
    return response!;
  }

  return {
    origin, tag, name, email, password, seeded, db, identity, access, factors, federation, chromium, errors,
    person, latestSession, signedIn, signedInWithClient, visit,
    close: async () => {
      await chromium.close();
      db.$client.close();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof panelHarness>>;

/** A link to one of Porto's emailed pages. Next's development payload has other "token=" text, such as cookies. */
export const emailedLink = /\?token=[0-9a-f]{64}/;

/** The invited person opens the newest link sent to them, on the /invite page, and creates the account. */
export async function acceptInvitation(page: Page, outboxDir: string, to: string, account: { name: string; password: string }) {
  const message = (await mailTo(outboxDir, to)).filter(({ kind }) => kind === "invitation").at(-1);
  assert.ok(message, "no invitation message");
  await page.goto(/https?:\/\/\S+\/invite\?token=[0-9a-f]{64}/.exec(message.text)![0]);
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Nome").fill(account.name);
  await page.getByLabel("Senha", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Criar minha conta" }).click();
  await page.getByRole("heading", { name: "Sua conta está pronta" }).waitFor();
}

export const row = (page: Page, text: string) => page.getByRole("row").filter({ hasText: text });
export const review = (page: Page) => page.getByRole("region", { name: /Revisar impacto|Mudança salva/ });

export async function accessible(page: Page, state: string) {
  await page.addScriptTag({ content: axe.source });
  // Porto has one, light look. A computer in dark mode must not change part of it.
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const violations = await page.evaluate(async () => {
      const { violations } = await (window as unknown as { axe: typeof axe }).axe.run(".admin", {
        runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      });
      return violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
    });
    assert.deepEqual(violations, [], `${state}, computer in ${colorScheme} mode`);
  }
  await page.emulateMedia({ colorScheme: null });
}

export async function noSidewaysScroll(page: Page, state: string) {
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  assert.ok(width[0] <= width[1], `${state}: the page is ${width[0]} px wide in a ${width[1]} px window`);
}

/** Saves the screen at the four reviewed widths and restores the window. */
export async function capture(page: Page, state: string) {
  if (!shots) return;
  const before = page.viewportSize()!;
  for (const width of [360, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await noSidewaysScroll(page, `${state} at ${width}`);
    await page.screenshot({ path: join(shots, `${state}-${width}.png`), fullPage: true, caret: "initial", style: "nextjs-portal{display:none}" });
  }
  await page.setViewportSize(before);
}

/** Presses Tab until the control has focus, as someone without a pointer would. */
export async function tabTo(page: Page, target: Locator) {
  await target.waitFor();
  for (let presses = 0; presses < 160; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail("The control cannot be reached with Tab.");
}

/**
 * Picks an option of a native select with the arrow keys. Not type-ahead: Playwright sends accented letters
 * without a key press, so typing stops at the first one.
 */
export async function chooseByKeyboard(page: Page, select: Locator, label: string) {
  await tabTo(page, select);
  const options = await select.locator("option").count();
  for (let presses = 0; presses < options; presses++) {
    if (await select.locator("option:checked").innerText() === label) return;
    await page.keyboard.press("ArrowDown");
  }
  assert.equal(await select.locator("option:checked").innerText(), label);
}
