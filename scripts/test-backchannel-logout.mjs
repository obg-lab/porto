// Local end-to-end run of back-channel logout with the reference relying party against a separate Porto process. Running this file copies the checkout (without .env) to a temporary directory,
// starts Porto there on a disposable libSQL file, and deletes everything when done. Requires openssl.
//
//   node scripts/test-backchannel-logout.mjs                  Porto on `next dev`
//   node scripts/test-backchannel-logout.mjs --runtime=azion  Porto on `azion dev`; also needs `azion` and `sqld`
//                                                             (~/.turso/sqld, or PORTO_SQLD_PATH)
//
// Nothing here prints passwords, secrets, cookies, codes or tokens.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createClient } from "@libsql/client";
import { createRemoteJWKSet, decodeProtectedHeader } from "jose";
import { createRelyingParty, relyingPartyServer, verifyLogoutToken } from "./reference-relying-party.mjs";

export { createRelyingParty, verifyLogoutToken };

// Everything below is the end-to-end run.

const run = promisify(execFile);
const random = () => randomBytes(32).toString("base64url");

async function freePort() {
  const server = createHttpServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}

async function certificate(dir, name) {
  const key = join(dir, `${name}.key`);
  const cert = join(dir, `${name}.crt`);
  await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=porto-test-${name}`,
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert]);
  return { certFile: cert, key: await readFile(key), cert: await readFile(cert) };
}

/** Request to a relying party, trusting exactly its self-signed certificate. */
function visit(url, ca, cookie) {
  return new Promise((done, fail) => {
    httpsRequest(url, { ca, headers: cookie ? { cookie } : {}, timeout: 30_000 }, (response) => {
      response.resume();
      response.on("end", () => done({
        status: response.statusCode, location: response.headers.location,
        cookie: response.headers["set-cookie"]?.[0].split(";")[0],
      }));
    }).on("error", fail).end();
  });
}

const unescapeHtml = (value) => value.replaceAll("&quot;", "\"").replaceAll("&#x27;", "'")
  .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** One Porto browser session: signs in through the real sign-in page and keeps its own cookie jar. */
function browser(issuer, credentials) {
  const jar = new Map();
  // Not fetch: it forces `sec-fetch-mode: cors`, and Porto only redirects what looks like a browser navigation.
  async function porto(url, init = {}) {
    const request = new Request(new URL(url, issuer), init);
    const body = init.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    const response = await new Promise((done, fail) => {
      httpRequest(request.url, {
        method: request.method, signal: AbortSignal.timeout(90_000),
        headers: {
          ...Object.fromEntries(request.headers), accept: "text/html", "sec-fetch-mode": "navigate",
          cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
          ...(body ? { "content-length": body.length } : {}),
        },
      }, (incoming) => {
        const chunks = [];
        incoming.on("data", (chunk) => chunks.push(chunk));
        incoming.on("end", () => {
          const headers = new Headers();
          for (let i = 0; i < incoming.rawHeaders.length; i += 2) headers.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
          const status = incoming.statusCode;
          done(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, headers }));
        });
      }).on("error", fail).end(body);
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const index = pair.indexOf("=");
      jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return response;
  }
  async function submit(page, password) {
    const html = await (await porto(page)).text();
    const form = new FormData();
    for (const [input] of html.matchAll(/<input[^>]*>/g)) {
      const name = /\sname="([^"]*)"/.exec(input)?.[1];
      if (name && /\stype="hidden"/.test(input)) form.set(name, unescapeHtml(/\svalue="([^"]*)"/.exec(input)?.[1] ?? ""));
    }
    assert.ok([...form.keys()].some((name) => name.startsWith("$ACTION")), "the sign-in page has no server action form");
    form.set("email", credentials.email);
    form.set("password", password);
    return porto(page, { method: "POST", headers: { origin: issuer }, body: form });
  }
  return {
    porto,
    /** Starts sign-in at an application and returns its local session. */
    async signInTo(app, { tryWrongPassword = false } = {}) {
      const begun = await visit(`${app.origin}/${app.name}/login`, app.ca);
      let response = await porto(begun.location);
      let location = response.headers.get("location");
      let prompted = false;
      if (location && new URL(location, issuer).pathname === "/sso/sign-in") {
        prompted = true;
        if (tryWrongPassword) await submit(location, "not-the-password");
        response = await submit(location, credentials.password);
        // A production build (`azion dev`) rate-limits sign-in; wait the window out once, as a person would.
        if ((await response.clone().text()).includes("Muitas tentativas")) {
          // Keep both querying while waiting: after about 10 s idle, the remote libSQL driver fails its next query
          // because the server expired the stream. That is a separate problem from the one under test here.
          for (let second = 0; second < 12; second += 3) {
            await new Promise((done) => setTimeout(done, 3000));
            // The page and the OAuth route handler each hold their own database connection.
            await Promise.all([porto(location), porto(begun.location)]);
          }
          response = await submit(location, credentials.password);
        }
        location = response.headers.get("location");
      }
      assert.ok(location?.startsWith(app.redirectUri), `no callback for ${app.name} (HTTP ${response.status})`);
      const callback = await visit(location, app.ca);
      assert.equal(callback.status, 303, `${app.name} callback failed`);
      const id = callback.cookie.split("=")[1];
      return { app, cookie: callback.cookie, sid: app.sids.get(id), prompted };
    },
    async signOut() {
      const started = performance.now();
      const response = await porto("/oauth/sign-out", { method: "POST", headers: { origin: issuer } });
      assert.equal(response.status, 200, "Porto sign-out failed");
      return Math.round(performance.now() - started);
    },
    async cookieSnapshot() {
      return new Map(jar);
    },
    /** Replays an earlier cookie jar, to prove a signed-out session cannot be reused. */
    restore(snapshot) {
      jar.clear();
      for (const [name, value] of snapshot) jar.set(name, value);
    },
  };
}

const sessionStatus = async ({ app, cookie }) => (await visit(`${app.origin}/${app.name}/session`, app.ca, cookie)).status;

async function needsSignIn(browser, app) {
  const begun = await visit(`${app.origin}/${app.name}/login`, app.ca);
  const location = (await browser.porto(begun.location)).headers.get("location");
  return new URL(location, begun.location).pathname === "/sso/sign-in";
}

async function privateCopy(root, dir) {
  const skip = /^(\.git|\.next|\.edge|\.open-next|\.claude|\.agents|\.env.*|.*\.db.*|tsconfig\.tsbuildinfo)$/;
  const entries = (await readdir(root)).filter((name) => !skip.test(name));
  await run("cp", ["-a", "--reflink=auto", ...entries.map((name) => join(root, name)), dir]);
}

/** The inherited environment without any Porto variable, so only the dummy values below apply. */
const cleanEnvironment = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PORTO_")));

function startPorto(command, args, options, logs) {
  const child = spawn(command, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  // The child leads its own process group, so an interrupted run has to end it explicitly.
  const interrupted = () => {
    process.kill(-child.pid, "SIGKILL");
    process.exitCode = 1;
    setImmediate(() => process.exit());
  };
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, interrupted);
  child.once("exit", () => { for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, interrupted); });
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on("line", (line) => logs.push(line));
  return child;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  process.kill(-child.pid, "SIGTERM");
  const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), 5000);
  await once(child, "exit");
  clearTimeout(timer);
}

async function waitFor(issuer, child) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, "Porto exited during startup");
    try {
      const response = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(60_000) });
      if (response.ok) return response.json();
      await response.body?.cancel();
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error("Porto did not become ready.");
}

const deliveryLogs = (logs) => logs.flatMap((line) => {
  try {
    const entry = JSON.parse(line.slice(line.indexOf("{")));
    return entry.event === "oidc.logout_delivery_completed" ? [entry] : [];
  } catch {
    return [];
  }
});

const passed = (message) => console.log(`ok - ${message}`);

// The second factor is set up in the browser, which has no screen for this run to use. Turn it on for the
// disposable owner with Porto's domain functions and keep one recovery code. It is never printed.
async function enrollOwner(checkout, env, tsx) {
  const script = `
    import { openDatabase } from "./src/identity/database";
    import { user } from "./src/identity/schema";
    import { createFactors } from "./src/mfa/factors";
    async function main() {
      const db = await openDatabase({ url: process.env.PORTO_DATABASE_URL! });
      const { id } = (await db.select({ id: user.id }).from(user).get())!;
      const { recoveryCodes } = await createFactors(db, process.env.PORTO_BETTER_AUTH_SECRET!).enroll(id);
      process.stdout.write("code:" + recoveryCodes[0]);
    }
    main();`;
  await writeFile(join(checkout, "enroll.ts"), script);
  const { stdout } = await run(tsx, ["enroll.ts"], { cwd: checkout, env: { ...env, PORTO_LOG_LEVEL: "error" } });
  await rm(join(checkout, "enroll.ts"));
  return stdout.slice(stdout.lastIndexOf("code:") + 5);
}

async function scenarios({ issuer, metadata, owner, apps, database }) {
  const login = await fetch(`${issuer}/api/admin/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: owner.email, password: owner.password, recoveryCode: owner.recoveryCode }), signal: AbortSignal.timeout(90_000),
  });
  assert.equal(login.status, 200, `administrative sign-in failed: ${(await login.clone().json().catch(() => undefined))?.error?.code ?? "no error code"}`);
  const { accessToken } = await login.json();
  // The browser signs in as a member, who needs no second factor.
  const member = { name: "Test Member", email: "member@example.test", password: random(), group: "member" };
  const created = await fetch(`${issuer}/api/admin/users`, {
    method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify(member), signal: AbortSignal.timeout(90_000),
  });
  assert.equal(created.status, 201, "creating the member failed");
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
  for (const app of apps) {
    const response = await fetch(`${issuer}/api/admin/oidc/clients`, {
      method: "POST", headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        name: app.name, redirectUris: [app.redirectUri], allowedScopes: ["openid"], backchannelLogoutUri: app.logoutUri,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    assert.equal(response.status, 201, `registration of ${app.name} failed`);
    const client = await response.json();
    Object.assign(app, { issuer, metadata, keys, clientId: client.client_id, clientSecret: client.client_secret });
    app.party = createRelyingParty({ issuer, clientId: app.clientId, keys });
  }
  const [forum, course, broken, slow, distrusted] = apps;
  const events = async () => (await database.execute("select type, outcome, client_id, session_id from auth_events")).rows;
  const describe = (rows) => rows.map((row) => `${row.type}:${row.outcome}`).sort();

  const first = browser(issuer, member);
  const second = browser(issuer, member);
  const forumSession = await first.signInTo(forum, { tryWrongPassword: true });
  const courseSession = await first.signInTo(course);
  assert.deepEqual([forumSession.prompted, courseSession.prompted], [true, false]);
  assert.equal(courseSession.sid, forumSession.sid);
  const others = [await second.signInTo(forum), await second.signInTo(course)];
  assert.notEqual(others[0].sid, forumSession.sid);
  const before = await first.cookieSnapshot();
  assert.deepEqual(await Promise.all([forumSession, courseSession, ...others].map(sessionStatus)), [204, 204, 204, 204]);
  passed("two browser sessions of one account are signed in to two applications over the network");

  await first.signOut();
  assert.deepEqual(await Promise.all([forumSession, courseSession].map(sessionStatus)), [401, 401]);
  assert.deepEqual([forum.answers, course.answers], [[204], [204]]);
  const { typ } = decodeProtectedHeader(new URLSearchParams(forum.deliveries[0].toString()).get("logout_token"));
  passed("one Porto sign-out cleared both clients' sessions (both answered 204 over verified TLS; "
    + `logout token typ: ${typ ?? "absent"})`);

  const rows = (await events()).filter((row) => row.session_id === forumSession.sid);
  assert.deepEqual(describe(rows), [
    "client_sign_out:success", "client_sign_out:success", "federated_sign_in:success", "federated_sign_in:success",
    "porto_sign_in:success", "porto_sign_out:success",
  ]);
  assert.deepEqual(rows.filter((row) => row.type === "client_sign_out").map((row) => row.client_id).sort(),
    [forum.clientId, course.clientId].sort());
  const all = describe(await events());
  assert.ok(all.includes("porto_sign_in:failure") && all.includes("admin_sign_in:success"));
  passed("the six audit events exist, plus the failed credential attempt and the administrative sign-in");

  first.restore(before);
  assert.ok(await needsSignIn(first, forum), "the signed-out Porto session was reused");
  assert.deepEqual(await Promise.all(others.map(sessionStatus)), [204, 204]);
  assert.ok(!await needsSignIn(second, forum), "the other browser session was signed out");
  passed("the old session cannot be reused; the other browser session and its client sessions are unaffected");

  const replayed = await new Promise((done, fail) => {
    httpsRequest(forum.logoutUri, {
      method: "POST", ca: forum.ca, headers: { "content-type": "application/x-www-form-urlencoded" },
    }, (response) => { response.resume(); done(response.statusCode); }).on("error", fail).end(forum.deliveries[0]);
  });
  assert.equal(replayed, 400);
  forum.answers.length = 0;
  passed("replaying a delivered logout token is answered with 400");

  const third = browser(issuer, member);
  const failing = [];
  for (const app of [forum, broken, slow, distrusted]) failing.push(await third.signInTo(app));
  const failingBefore = await third.cookieSnapshot();
  const elapsed = await third.signOut();
  assert.ok(elapsed >= 4500, `sign-out returned after ${elapsed} ms, before the delivery timeout`);
  const outcomes = (await events()).filter((row) => row.session_id === failing[0].sid && row.type.endsWith("sign_out"));
  const byClient = Object.fromEntries(outcomes.map((row) => [row.client_id ?? "porto", row.outcome]));
  assert.deepEqual(byClient, {
    porto: "success", [forum.clientId]: "success", [broken.clientId]: "failure",
    [slow.clientId]: "failure", [distrusted.clientId]: "failure",
  });
  assert.deepEqual([broken.deliveries.length, slow.deliveries.length, distrusted.deliveries.length], [1, 1, 0]);
  assert.deepEqual(await Promise.all(failing.map(sessionStatus)), [401, 204, 204, 204]);
  third.restore(failingBefore);
  assert.ok(await needsSignIn(third, forum), "a failed delivery restored the Porto session");
  assert.deepEqual(await Promise.all(others.map(sessionStatus)), [204, 204]);
  passed(`an erroring, a hanging (sign-out took ${elapsed} ms) and an untrusted-certificate receiver are each `
    + "recorded as failure, the healthy one as success, and the Porto session stays ended");
}

/** The Azion runtime cannot open `file:` databases, so it gets a disposable libSQL server instead. */
async function startDatabaseServer(work, logs) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child = startPorto(process.env.PORTO_SQLD_PATH ?? join(homedir(), ".turso/sqld"),
    ["--db-path", join(work, "sqld"), "--http-listen-addr", `127.0.0.1:${port}`], { cwd: work, env: cleanEnvironment() }, logs);
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await (await fetch(`${url}/health`)).body?.cancel();
      return { child, url };
    } catch {
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  await stop(child);
  throw new Error("sqld did not start.");
}

async function endToEnd(runtime) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const work = await mkdtemp(join(tmpdir(), "porto-backchannel-"));
  const logs = [];
  const servers = [];
  let porto;
  let sqld;
  let database;
  try {
    const checkout = join(work, "porto");
    await run("mkdir", [checkout]);
    await privateCopy(root, checkout);
    const tls = await certificate(work, "trusted");
    const trusted = await relyingPartyServer(tls);
    const untrusted = await relyingPartyServer(await certificate(work, "untrusted"));
    servers.push(trusted, untrusted);
    const apps = [
      trusted.add("forum"), trusted.add("course"), trusted.add("broken", "error"), trusted.add("slow", "timeout"),
      untrusted.add("distrusted"),
    ];
    const port = await freePort();
    const issuer = `http://127.0.0.1:${port}`;
    const owner = { name: "Test Owner", email: "owner@example.test", password: random() };
    if (runtime === "azion") sqld = await startDatabaseServer(work, []);
    const databaseUrl = sqld?.url ?? `file:${join(work, "porto.db")}`;
    const env = {
      ...cleanEnvironment(), NEXT_TELEMETRY_DISABLED: "1", NODE_EXTRA_CA_CERTS: tls.certFile,
      PORTO_DATABASE_URL: databaseUrl, PORTO_BETTER_AUTH_URL: issuer,
      PORTO_BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), PORTO_ADMIN_JWT_TTL_SECONDS: "900",
      PORTO_LOG_LEVEL: "info", PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS: apps.map((app) => app.logoutUri).join(","),
      PORTO_OWNER_NAME: owner.name, PORTO_OWNER_EMAIL: owner.email, PORTO_OWNER_PASSWORD: owner.password,
    };
    const tsx = join(checkout, "node_modules/.bin/tsx");
    for (const command of ["migrate", "seed"]) await run(tsx, ["scripts/database.ts", command], { cwd: checkout, env });
    owner.recoveryCode = await enrollOwner(checkout, env, tsx);
    if (runtime === "azion") {
      // An empty home directory: the CLI finds no token, so neither command can reach the Azion account.
      const cli = { ...env, HOME: join(work, "home"), npm_config_cache: join(homedir(), ".npm") };
      await run("mkdir", [cli.HOME]);
      await run("azion", ["build", "--yes"], { cwd: checkout, env: cli, maxBuffer: 64 * 1024 * 1024, timeout: 600_000 })
        .catch((error) => {
          console.error(String(error.stdout).split("\n").slice(-25).join("\n"));
          throw error;
        });
      porto = startPorto("azion", ["dev", "--yes", "--skip-framework-build", "--port", String(port)],
        { cwd: checkout, env: cli }, logs);
    } else {
      porto = startPorto(process.execPath, ["node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", String(port)],
        { cwd: checkout, env }, logs);
    }
    const metadata = await waitFor(issuer, porto);
    database = createClient({ url: databaseUrl });
    await scenarios({ issuer, metadata, owner, apps, database });
  } finally {
    for (const { status, reason, outcome } of deliveryLogs(logs)) {
      console.log(`Porto delivery log: outcome=${outcome} status=${status ?? "-"} reason=${reason ?? "-"}`);
    }
    database?.close();
    if (porto) await stop(porto);
    if (sqld) await stop(sqld.child);
    for (const server of servers) server.close();
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runtime = process.argv.includes("--runtime=azion") ? "azion" : "next";
  endToEnd(runtime).catch((error) => {
    console.error(`FAILED: ${error.message}`);
    process.exitCode = 1;
  });
}
