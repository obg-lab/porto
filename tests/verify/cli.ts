// `pnpm verify <command>`: launches a disposable Porto and drives it through a real browser, one command at a time.
// The verify-porto skill explains when and how to use it.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { createClient } from "@libsql/client";
import { chromium, type Locator, type Page } from "playwright";
import { mailTo } from "../e2e/admin-support";
import { enterSecondFactor, setUpSecondFactor, submitPassword } from "../e2e/support";
import {
  evidenceDir, isOurs, launchedRuns, privateDir, readState, redact, sourceRevision, type State, valueOf, writeState,
} from "./state";

const help = `pnpm verify <command> [--run <id>] [--as <person>]

  launch                        start a disposable Porto and print its run ID
  doctor                        read-only: is this run worth driving?
  stop                          stop what launch started; the evidence stays

  sign-in [path]                sign in as --as, with the second factor when Porto asks for one
  open <path>                   go to a page, or to @app.home, the connected application
  click <role> <name>           fill <label> <value>     choose <label> <option>
  check <label>                 press <key>
  expect <text>                 fail unless the text becomes visible (--wait <seconds>, default 30)
  gone <text>                   fail unless the text is not visible
  see                           print the page as roles and names
  cdp                           print the DevTools port of the browser, for tools that inspect a rendered page
  shot <name>                   keep a screenshot and the roles and names (--width <px>, default 1280)
  mail <address>                list the messages sent to an address, without their links
  open-mail <address> <kind>    open the link of the newest message: invitation, password_recovery, email_verification
  connect-app <resource key>    copy the client ID and secret on screen into the application

  --as <person>   whose browser: owner (default), or any name; each has its own cookies
  --in <role:text>  look only inside, for example --in "row:Ana Lima" or --in "region:Revisar impacto"
  --loose         accept part of a name or label
  Values: @<person>.email, @<person>.password, @app.home, @app.redirect, @app.logout, @app.protected`;

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    run: { type: "string" }, as: { type: "string", default: "owner" }, in: { type: "string" }, loose: { type: "boolean", default: false },
    wait: { type: "string", default: "30" }, width: { type: "string", default: "1280" },
  },
});
const [command, ...args] = positionals;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
for (const name of [options.run, options.as]) {
  if (name !== undefined && !/^[a-z0-9][a-z0-9-]*$/i.test(name)) throw new Error("A run or person is letters, digits, and hyphens.");
}

function argument(index: number, name: string) {
  if (args[index] === undefined) throw new Error(`Missing <${name}>.\n\n${help}`);
  return args[index];
}

function currentRun() {
  if (options.run) return options.run;
  const runs = launchedRuns();
  if (runs.length === 1) return runs[0];
  throw new Error(runs.length ? `Several runs exist; pass --run: ${runs.join(", ")}` : "Nothing is launched. Run: pnpm verify launch");
}

async function launch() {
  const run = options.run ?? `run-${Date.now().toString(36)}`;
  if (existsSync(privateDir(run))) throw new Error(`${run} is already launched. Stop it first, or use another --run.`);
  mkdirSync(privateDir(run), { recursive: true, mode: 0o700 });
  mkdirSync(evidenceDir(run), { recursive: true });
  const logFile = join(privateDir(run), "launch.log");
  const log = openSync(logFile, "a");
  const server = spawn(process.execPath, ["--import", "tsx", "tests/verify/server.ts", run, privateDir(run)],
    { detached: true, stdio: ["ignore", log, log] });
  server.unref();
  writeFileSync(join(privateDir(run), "server.pid"), String(server.pid));
  for (const deadline = Date.now() + 180_000; !readState(run);) {
    if (server.exitCode !== null || server.signalCode !== null || Date.now() > deadline) {
      if (server.exitCode === null && server.signalCode === null) {
        server.kill("SIGTERM"); // It removes its own copy of Porto.
        await once(server, "exit");
      }
      const tail = readFileSync(logFile, "utf8").split("\n").slice(-30).join("\n");
      rmSync(privateDir(run), { recursive: true, force: true });
      throw new Error(`Porto did not start.\n${tail}`);
    }
    await pause(200);
  }
  console.log(`run: ${run}\norigin: ${readState(run)!.origin}\nevidence: ${relative(process.cwd(), evidenceDir(run))}`);
}

async function doctor() {
  const run = currentRun();
  const state = readState(run);
  if (!state) throw new Error(`${run} is not launched.`);
  const checks: [string, boolean, string?][] = [["Porto's process is this run's", isOurs(state.serverPid, run)]];
  const issuer = await fetch(`${state.origin}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(30_000) })
    .then(async (response) => (await response.json()).issuer as string, () => undefined);
  checks.push([`${state.origin} answers as itself`, issuer === state.origin]);
  if (existsSync(state.databaseUrl.replace(/^file:/, ""))) {
    const database = createClient({ url: state.databaseUrl });
    const count = async (query: string) => Number((await database.execute(query)).rows[0].n);
    const migrations = readdirSync("drizzle", { withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
    checks.push(["every migration is applied", await count("select count(*) n from __drizzle_migrations") === migrations]);
    checks.push(["an owner exists", await count("select count(*) n from user where \"group\" = 'owner'") > 0]);
    database.close();
  } else checks.push(["the database exists", false]);
  checks.push(["it runs the code in this checkout", state.revision === sourceRevision(), "the code changed: stop and launch again"]);
  for (const [name, passed, hint] of checks) console.log(`${passed ? "ok  " : "FAIL"} ${name}${!passed && hint ? ` (${hint})` : ""}`);
  if (checks.some(([, passed]) => !passed)) throw new Error("Not worth driving.");
  console.log(`${run} is ready to drive`);
}

async function stop() {
  const run = currentRun();
  if (!existsSync(privateDir(run))) throw new Error(`${run} is not launched.`);
  const groups = Object.values(readState(run)?.browsers ?? {}).map(({ pid }) => pid);
  // Known before the state is, so an interrupted launch can be stopped too.
  const pidFile = join(privateDir(run), "server.pid");
  const server = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
  for (const [pid, target] of [...groups.map((pid) => [pid, -pid]), [server, server]]) {
    if (!pid || !isOurs(pid, run)) continue;
    process.kill(target, "SIGTERM");
    for (let waited = 0; isOurs(pid, run); waited += 100) {
      if (waited === 10_000) process.kill(target, "SIGKILL");
      if (waited > 15_000) throw new Error(`Process ${pid} did not stop.`);
      await pause(100);
    }
  }
  rmSync(privateDir(run), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(`stopped ${run}; evidence kept in ${relative(process.cwd(), evidenceDir(run))}`);
}

/** The person's browser stays open between commands, as a process of its own. */
async function browserOf(run: string, state: State, person: string): Promise<Page> {
  let browser = state.browsers[person];
  if (!browser || !isOurs(browser.pid, run)) {
    const profile = join(privateDir(run), `browser-${person}`);
    rmSync(join(profile, "DevToolsActivePort"), { force: true });
    const child = spawn(chromium.executablePath(), [
      "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-dev-shm-usage",
      "--no-sandbox", // As Playwright launches it: only this run's own pages are opened.
      "--ignore-certificate-errors", // The application's certificate is made for the run.
      "--password-store=basic", "--use-mock-keychain", "--lang=pt-BR", "--window-size=1280,900", "--hide-scrollbars", "about:blank",
    ], { detached: true, stdio: "ignore" });
    child.unref();
    for (let waited = 0; ; waited += 100) {
      const [port, path] = existsSync(join(profile, "DevToolsActivePort"))
        ? readFileSync(join(profile, "DevToolsActivePort"), "utf8").trim().split("\n") : [];
      if (path) {
        browser = { pid: child.pid!, endpoint: `ws://127.0.0.1:${port}${path}` };
        break;
      }
      if (child.exitCode !== null || waited > 30_000) throw new Error("Chromium did not start. Run: pnpm exec playwright install chromium");
      await pause(100);
    }
    state.browsers[person] = browser;
    writeState(run, state);
  }
  const [context] = (await chromium.connectOverCDP(browser.endpoint)).contexts();
  context.setDefaultTimeout(Number(options.wait) * 1000);
  return context.pages()[0] ?? await context.newPage();
}

async function drive() {
  const run = currentRun();
  const state = readState(run);
  if (!state) throw new Error(`${run} is not launched.`);
  const say = (text: string) => console.log(redact(state, text));
  const page = await browserOf(run, state, options.as);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text().slice(0, 1000));
  });

  const exact = !options.loose;
  type Role = Parameters<Page["getByRole"]>[0];
  let scope: Page | Locator = page;
  if (options.in) {
    const [role, ...rest] = options.in.split(":");
    const text = rest.join(":");
    // A row or item is known by what it contains, a region by its name.
    scope = role === "row" || role === "listitem"
      ? page.getByRole(role).filter({ hasText: text }) : page.getByRole(role as Role, { name: text });
  }
  const settled = () => page.waitForLoadState("networkidle", { timeout: 20_000 }); // Until then a form may not be hydrated.
  const open = async (url: string) => {
    const response = await page.goto(url);
    await settled();
    return response?.status();
  };

  const commands: Record<string, () => Promise<string | void>> = {
    async open() {
      const target = valueOf(state, argument(0, "path"));
      return `HTTP ${await open(target.startsWith("/") ? `${state.origin}${target}` : target)}`;
    },
    async "sign-in"() {
      const path = args[0] ?? "/admin";
      const account = state.accounts[options.as];
      if (!account) throw new Error(`Nobody is called ${options.as} yet. Invite @${options.as}.email first.`);
      await open(`${state.origin}${path}`);
      const at = (...paths: string[]) => paths.includes(new URL(page.url()).pathname);
      if (!at("/sso/sign-in")) return "already signed in";
      await submitPassword(page, account);
      // The destination can be the address for a moment before Porto asks for the second factor: wait for a screen.
      const screen = async () => {
        const title = page.getByRole("heading", { level: 1 });
        for (const deadline = Date.now() + Number(options.wait) * 1000; at("/sso/sign-in") || !(await title.count());) {
          if (Date.now() > deadline) throw new Error(`Sign-in did not finish:\n${await page.locator("body").innerText()}`);
          await pause(100);
        }
        await settled();
      };
      await screen();
      if (at("/sso/mfa/setup")) account.secret = (await setUpSecondFactor(page)).secret;
      else if (at("/sso/second-factor")) {
        if (!account.secret) throw new Error("This account's second factor was not set up by this run.");
        // Porto takes each code once.
        while (Math.floor(Date.now() / 30_000) <= (account.lastStep ?? 0)) await pause(500);
        await enterSecondFactor(page, { secret: account.secret });
      }
      account.lastStep = Math.floor(Date.now() / 30_000);
      writeState(run, state);
      await page.waitForURL((url) => url.pathname === new URL(path, state.origin).pathname);
      await screen();
    },
    async click() {
      await scope.getByRole(argument(0, "role") as Role, { name: argument(1, "name"), exact }).click();
      await settled();
    },
    async fill() {
      const value = valueOf(state, argument(1, "value"));
      writeState(run, state);
      await scope.getByLabel(argument(0, "label"), { exact }).fill(value);
    },
    async choose() {
      await scope.getByRole("combobox", { name: argument(0, "label"), exact }).selectOption({ label: argument(1, "option") });
      await settled();
    },
    check: () => scope.getByLabel(argument(0, "label"), { exact }).check(),
    async press() {
      await page.keyboard.press(argument(0, "key"));
      await settled();
    },
    expect: () => scope.getByText(valueOf(state, argument(0, "text"))).filter({ visible: true }).first().waitFor(),
    async gone() {
      const matches = scope.getByText(valueOf(state, argument(0, "text"))).filter({ visible: true });
      if (await matches.count()) throw new Error("The text is visible.");
    },
    see: () => (options.in ? scope as Locator : page.locator("body")).ariaSnapshot(),
    async shot() {
      const name = argument(0, "name");
      if (!/^[\w-]+$/.test(name)) throw new Error("A shot name is letters, digits, hyphens, and underscores.");
      await page.setViewportSize({ width: Number(options.width), height: 900 });
      await page.evaluate(() => scrollTo(0, 0)); // A sticky sidebar is drawn where the page was scrolled to.
      const file = join(evidenceDir(run), name);
      await page.screenshot({ path: `${file}.png`, fullPage: true, style: "nextjs-portal{display:none}" });
      writeFileSync(`${file}.aria.txt`, redact(state, `${new URL(page.url()).pathname}\n${await page.locator("body").ariaSnapshot()}\n`));
      return relative(process.cwd(), `${file}.png`);
    },
    async cdp() {
      return new URL(state.browsers[options.as].endpoint).port;
    },
    async mail() {
      const messages = await mailTo(state.outbox, valueOf(state, argument(0, "address")));
      return messages.map(({ kind }) => kind).join("\n") || "no messages";
    },
    async "open-mail"() {
      const kind = argument(1, "kind");
      const message = (await mailTo(state.outbox, valueOf(state, argument(0, "address")))).filter((item) => item.kind === kind).at(-1);
      const link = message && /https?:\/\/\S+\?token=[0-9a-f]{64}/.exec(message.text)?.[0];
      if (!link) throw new Error(`No ${kind} message with a link.`);
      return `HTTP ${await open(link)}`;
    },
    async "connect-app"() {
      const secret = page.getByRole("region", { name: "Guarde o segredo agora" });
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: state.origin });
      const clientId = await secret.locator("code").first().innerText();
      await secret.getByRole("button", { name: "Copiar segredo" }).click();
      await secret.getByText("Copiado.").waitFor();
      const clientSecret = await page.evaluate(() => navigator.clipboard.readText());
      const file = join(privateDir(run), "app.json");
      writeFileSync(`${file}.next`, JSON.stringify({ clientId, clientSecret, requiredEntitlement: argument(0, "resource key") }), { mode: 0o600 });
      renameSync(`${file}.next`, file);
      await pause(1500); // The application looks for new settings every 300 ms.
    },
  };
  if (!Object.hasOwn(commands, command)) throw new Error(help);

  // The development server's own badge covers "Sair" in the sidebar.
  await page.addStyleTag({ content: "nextjs-portal{display:none}" });
  const line = `${options.as}: ${[command, ...args].join(" ")}${options.in ? ` --in ${options.in}` : ""}`;
  const record = (result: string) =>
    appendFileSync(join(evidenceDir(run), "actions.log"), redact(state, `${new Date().toISOString()} ${line} -> ${result}\n`));
  try {
    const result = await commands[command]();
    const { origin, pathname } = new URL(page.url());
    const where = `${origin === state.origin ? "" : origin}${pathname}`;
    const heading = await page.locator("h1").first().innerText({ timeout: 1000 }).catch(() => "no heading");
    if (result) say(result);
    say(`at ${where} · ${heading}`);
    record(`ok, at ${where} · ${heading}`);
  } catch (error) {
    record(`FAILED, at ${new URL(page.url()).pathname}`);
    throw error;
  } finally {
    for (const error of errors) {
      say(`PAGE ERROR ${error}`);
      record(`PAGE ERROR ${error}`);
    }
  }
}

async function main() {
  if (!command || command === "help") return console.log(help);
  await (({ launch, doctor, stop } as Record<string, () => Promise<void>>)[command] ?? drive)();
}

main().then(() => process.exit(0), (error: unknown) => {
  const [run] = options.run ? [options.run] : launchedRuns();
  console.error(redact(run ? readState(run) : undefined, error instanceof Error ? error.message : String(error)));
  process.exit(1); // Leaves the browser open: closing the connection is enough.
});
