// Spec 004, acceptance criterion 5: the Spec 003 client in a real browser against the FastMCP proof of concept
// on `azion dev`. The checkout in PORTO_MCP_POC_DIR (default ../fastmcp-oauth) is only read: a pinned revision
// is exported to a temporary directory and runs there.
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import {
  api, createGrant, createResource, createUser, deleteGrant, expectStatus, origin, ownerToken,
  registerClient, setting,
} from "../functional/support";
import { freePort, launchChromium, signInThrough } from "./support";

const run = promisify(execFile);
const revision = "ffb73f5fd88998a958524d97301e87f8aaac05d2"; // Pinned by Spec 003.
const source = resolve(process.env.PORTO_MCP_POC_DIR ?? "../fastmcp-oauth");
const resource = setting("PORTO_TEST_MCP_RESOURCE_URL");

let work: string;
let poc: string;
let mcp: ChildProcess | undefined;
let mcpOutput = "";
let callback: string;
let client: { id: string; secret: string };
let apiResource: { id: string };
let chromium: Awaited<ReturnType<typeof launchChromium>>;

const cleanEnvironment = () => Object.fromEntries(Object.entries(process.env)
  .filter(([name]) => !name.startsWith("PORTO_") && !name.startsWith("OIDC_") && !name.startsWith("MCP_")
    && name !== "NODE_OPTIONS" && name !== "NODE_TEST_CONTEXT")) as NodeJS.ProcessEnv;

before(async () => {
  assert.ok(existsSync(join(source, "node_modules")), `no installed fastmcp-oauth checkout at ${source}; set PORTO_MCP_POC_DIR`);
  work = await mkdtemp(join(tmpdir(), "porto-e2e-mcp-"));
  poc = join(work, "poc");
  const home = join(work, "home");
  await Promise.all([mkdir(poc), mkdir(home)]);
  await run("git", ["-C", source, "archive", "--output", join(work, "poc.tar"), revision]);
  await run("tar", ["-xf", join(work, "poc.tar"), "-C", poc]);
  await cp(join(source, "node_modules"), join(poc, "node_modules"), { recursive: true, verbatimSymlinks: true });

  apiResource = await createResource({ type: "api", audience: resource });
  callback = `http://127.0.0.1:${await freePort()}/callback`;
  client = await registerClient({ redirectUris: [callback], allowedScopes: ["mcp:tools"], resources: [resource] });
  await writeFile(join(poc, ".env"), [
    `OIDC_ISSUER=${origin}`, `MCP_RESOURCE_URL=${resource}`, "OIDC_REQUIRED_SCOPES=mcp:tools", "OIDC_ALGORITHMS=RS256",
    `OIDC_ALLOWED_CLIENT_IDS=${client.id}`, "",
  ].join("\n"));

  // An empty home directory: the CLI finds no token, so it cannot reach the Azion account.
  const server = spawn("azion", ["dev", "--yes", "--port", new URL(resource).port], {
    cwd: poc, detached: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...cleanEnvironment(), HOME: home, npm_config_cache: join(homedir(), ".npm") },
  });
  mcp = server;
  let failure: Error | undefined;
  server.on("error", (error) => { failure = error; });
  for (const stream of [server.stdout!, server.stderr!]) stream.on("data", (chunk) => { mcpOutput = (mcpOutput + chunk).slice(-4000); });
  const metadata = new URL("/.well-known/oauth-protected-resource/mcp", resource);
  for (const deadline = Date.now() + 180_000; ;) {
    assert.ok(!failure && server.exitCode === null && Date.now() < deadline, `azion dev did not start.\n${failure?.message ?? mcpOutput}`);
    const response = await fetch(metadata, { signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
    await response?.body?.cancel();
    if (response?.ok) break;
    await new Promise((done) => setTimeout(done, 500));
  }
  chromium = await launchChromium();
});

after(async () => {
  await chromium?.close();
  if (mcp?.pid && mcp.exitCode === null && mcp.signalCode === null) {
    const exited = once(mcp, "exit");
    process.kill(-mcp.pid, "SIGTERM");
    const timer = setTimeout(() => process.kill(-mcp!.pid!, "SIGKILL"), 5000);
    await exited;
    clearTimeout(timer);
  }
  if (work) await rm(work, { recursive: true, force: true });
});

/** One run of the single-use client of Spec 003, driven through the browser from its start page. */
async function useMcp(session: Awaited<ReturnType<typeof chromium.session>>, account: { email: string; password: string }) {
  const process_ = spawn(process.execPath, ["scripts/test-mcp-oauth.mjs"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...cleanEnvironment(), PORTO_MCP_POC_DIR: poc, PORTO_OIDC_CLIENT_ID: client.id, PORTO_OIDC_CLIENT_SECRET: client.secret,
      PORTO_MCP_TEST_ISSUER: origin, PORTO_MCP_TEST_RESOURCE_URL: resource, PORTO_MCP_TEST_CALLBACK_URL: callback,
    },
  });
  const output = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"] as const) process_[name]!.on("data", (chunk) => { output[name] += chunk; });
  const exited = once(process_, "close");
  const timer = setTimeout(() => process_.kill("SIGKILL"), 90_000);
  try {
    while (!output.stdout.includes("to sign in.")) {
      assert.equal(process_.exitCode, null, `the MCP client did not start: ${output.stderr}`);
      await new Promise((done) => setTimeout(done, 100));
    }
    const { page } = session;
    await signInThrough(page, () => page.goto(new URL("/", callback).href), new RegExp(`^${callback}\\?`), account);
    const shown = await page.locator("body").textContent() as string;
    const [code] = await exited;
    return { code: code as number, shown, ...output };
  } finally {
    clearTimeout(timer);
    if (process_.exitCode === null) process_.kill("SIGKILL");
  }
}

function assertHello({ code, shown, stdout }: Awaited<ReturnType<typeof useMcp>>) {
  assert.equal(shown, "MCP_OAUTH_TEST_OK: Hello, Porto!");
  assert.match(stdout, /MCP_OAUTH_TEST_OK: Hello, Porto!/);
  assert.equal(code, 0);
}

function assertNoToken({ code, shown, stdout, stderr }: Awaited<ReturnType<typeof useMcp>>, who: string) {
  assert.match(stderr, /Token exchange failed \(HTTP (400|403)\)/, `${who}: the token endpoint refuses`);
  assert.match(shown, /OAuth\/MCP test failed/, who);
  assert.doesNotMatch(stdout + shown, /Hello, Porto!/, who);
  assert.equal(code, 1, who);
}

test("criterion 5: the MCP answers only an entitled account", async () => {
  const [owner, member] = await Promise.all([chromium.session(), chromium.session()]);
  const account = await createUser();
  // Not the seeded owner: the other tests turn on its second factor, which has no screen yet.
  const ungrantedOwner = await createUser("owner");

  assertNoToken(await useMcp(owner, ungrantedOwner), "an owner without a grant");
  assertNoToken(await useMcp(member, account), "a member without a grant");

  const grant = await createGrant(apiResource.id, { userId: account.id });
  assertHello(await useMcp(member, account));

  await deleteGrant(grant.id);
  assertNoToken(await useMcp(member, account), "after the grant was removed");
  assert.equal(member.counter.prompts, 1, "the Porto session stayed open; only the grant changed");

  const listed = await api("GET", `/api/admin/grants?resourceId=${apiResource.id}`, { token: await ownerToken() });
  assert.deepEqual(expectStatus(listed, 200).grants, [], "the owner never had a grant");
});
