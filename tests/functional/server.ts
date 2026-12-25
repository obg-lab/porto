// Runs `next dev` from a private copy of the checkout on a disposable libSQL file. A copy because Next allows
// one dev server per checkout and both dev and build write to .next, and a `distDir` would need a change to
// next.config. `next dev` because a production build takes longer, refuses the http loopback resource and
// callback URLs, and rate limits sign-in. node_modules is hard-linked (about a second); Turbopack rejects a
// symlink that leaves its root. Only the listed paths are copied, so no .env file can reach the server.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, rmSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createClient } from "@libsql/client";

const run = promisify(execFile);
const root = process.cwd(); // pnpm runs scripts at the package root.
const sources = [
  "app", "src", "drizzle", "public", "scripts/database.ts",
  "next.config.ts", "postcss.config.mjs", "tsconfig.json", "package.json", "pnpm-lock.yaml",
];
const random = () => randomBytes(32).toString("base64url");

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

async function copyCheckout(dir: string) {
  for (const source of sources) await cp(join(root, source), join(dir, source), { recursive: true });
  const modules = join(root, "node_modules");
  // Hard links fail across file systems (a tmpfs /tmp, for example); copy there instead.
  await run("cp", ["-al", modules, join(dir, "node_modules")]).catch(async () => {
    await rm(join(dir, "node_modules"), { recursive: true, force: true });
    await run("cp", ["-a", modules, join(dir, "node_modules")]);
  });
}

async function ownerId(databaseUrl: string) {
  const database = createClient({ url: databaseUrl });
  try {
    const { rows } = await database.execute("select id from user where \"group\" = 'owner'");
    return String(rows[0].id);
  } finally {
    database.close();
  }
}

async function stopProcess(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const exited = once(child, "exit");
  process.kill(-child.pid, "SIGTERM");
  const timer = setTimeout(() => process.kill(-child.pid!, "SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
}

/**
 * `email`: the outbox, where tests read the links; an outbox that refuses every write, as a provider that
 * fails; or no email settings at all. Never a real provider.
 */
export async function startPorto(options: { mcpResource?: string; email?: "outbox" | "failing" | "unconfigured" } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "porto-functional-"));
  let child: ChildProcess | undefined;
  const interrupted = () => {
    if (child?.pid && child.exitCode === null) process.kill(-child.pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
    process.exit(1);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, interrupted);
  async function stop() {
    if (child) await stopProcess(child);
    for (const signal of signals) process.off(signal, interrupted);
    await rm(dir, { recursive: true, force: true });
  }

  try {
    await copyCheckout(dir);
    const tlsKey = join(dir, "receiver.key");
    const tlsCert = join(dir, "receiver.crt");
    await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=porto-functional",
      "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", tlsKey, "-out", tlsCert]);

    const port = await freePort();
    const logoutPort = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const databaseUrl = `file:${join(dir, "porto.db")}`;
    // By default only an identifier: nothing connects to it.
    const resource = options.mcpResource ?? "http://127.0.0.1:9/mcp";
    const receiver = `https://127.0.0.1:${logoutPort}`;
    const owner = { email: "owner@example.test", password: random() };
    const inherited = Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => !name.startsWith("PORTO_") && name !== "NODE_ENV" && name !== "NODE_OPTIONS"));
    const env: NodeJS.ProcessEnv = {
      ...inherited,
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_EXTRA_CA_CERTS: tlsCert,
      PORTO_DATABASE_URL: databaseUrl,
      PORTO_BETTER_AUTH_URL: origin,
      PORTO_BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
      PORTO_ADMIN_JWT_TTL_SECONDS: "900",
      PORTO_OWNER_NAME: "Functional Owner",
      PORTO_OWNER_EMAIL: owner.email,
      PORTO_OWNER_PASSWORD: owner.password,
      PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS:
        ["https://app.example.test/logout", `${receiver}/first`, `${receiver}/second`, `${receiver}/failing`].join(","),
      PORTO_OAUTH_MCP_RESOURCE_URL: resource,
      ...(options.email === "unconfigured" ? {} : { PORTO_EMAIL_PROVIDER: "outbox" }),
    };
    // Where Porto writes the outbox, inside the private copy.
    const outbox = join(dir, ".porto-outbox");
    if (options.email === "failing") await writeFile(outbox, "not a directory");

    const tsx = join(dir, "node_modules/.bin/tsx");
    for (const command of ["migrate", "seed"]) await run(tsx, ["scripts/database.ts", command], { cwd: dir, env });
    // The replaced allowlist names the owner, so tests prove that Porto ignores it: no grant, no token.
    env.PORTO_OAUTH_MCP_ACCOUNT_IDS = await ownerId(databaseUrl);

    const logFile = join(dir, "porto.log");
    const log = createWriteStream(logFile);
    child = spawn(process.execPath, [join(dir, "node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: dir, env, detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout!.pipe(log, { end: false });
    child.stderr!.pipe(log, { end: false });
    child.once("close", () => log.end());

    const deadline = Date.now() + 120_000;
    for (;;) {
      if (child.exitCode !== null || Date.now() > deadline) {
        const tail = (await readFile(logFile, "utf8")).split("\n").slice(-30).join("\n");
        throw new Error(`Porto did not become ready.\n${tail}`);
      }
      const ready = await fetch(`${origin}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(60_000) })
        .then(async (response) => { await response.body?.cancel(); return response.ok; }, () => false);
      if (ready) break;
      await new Promise((done) => setTimeout(done, 250));
    }

    return {
      stop,
      /** Copies the server log and Next's route table out of the disposable directory. */
      async keepEvidence() {
        const kept = await mkdtemp(join(tmpdir(), "porto-functional-failure-"));
        await cp(logFile, join(kept, "porto.log"));
        await cp(join(dir, ".next/dev/server/app-paths-manifest.json"), join(kept, "routes.json")).catch(() => {});
        return kept;
      },
      testEnvironment: {
        PORTO_TEST_ORIGIN: origin,
        // For mfa-support.ts, which sets up second factors with Porto's domain functions.
        PORTO_TEST_AUTH_SECRET: env.PORTO_BETTER_AUTH_SECRET!,
        PORTO_TEST_OWNER_EMAIL: owner.email,
        PORTO_TEST_OWNER_PASSWORD: owner.password,
        PORTO_TEST_MCP_RESOURCE_URL: resource,
        PORTO_TEST_DATABASE_URL: databaseUrl,
        PORTO_TEST_LOG_FILE: logFile,
        PORTO_TEST_OUTBOX_DIR: outbox,
        PORTO_TEST_RECEIVER_URL: receiver,
        PORTO_TEST_TLS_KEY: tlsKey,
        PORTO_TEST_TLS_CERT: tlsCert,
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
