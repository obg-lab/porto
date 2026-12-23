// Verifies a running Porto deployment against specs 001 and 002, using only its public HTTP interface.
// Usage:
//   PORTO_VERIFY_TARGET_URL=https://porto.example.com node --env-file=.env scripts/verify-deployment.mjs
// Also reads PORTO_OWNER_EMAIL, PORTO_OWNER_PASSWORD and PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS.
// Optional:
//   PORTO_VERIFY_PLAYWRIGHT_DIR  directory of an installed `playwright` package, for the browser sign-in.
//   PORTO_VERIFY_CLIENT_ID and PORTO_VERIFY_CLIENT_SECRET  reuse a client; clients cannot be deleted.
// The last-owner rule is deliberately not exercised here: a failure could remove the real owner.
// Never print response bodies, cookies, codes or browser errors: they can carry credentials.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createLocalJWKSet, jwtVerify } from "jose";

const disposableName = "Porto deploy check";
const clientName = "Production SSO Test";
// The .invalid top-level domain never resolves, so codes reach nobody.
const redirectUri = "https://porto-deploy-check.invalid/callback";
const unregisteredUri = "https://porto-deploy-check-unregistered.invalid/callback";

export function readConfig(env) {
  const required = (name) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing ${name}.`);
    return value;
  };
  const url = new URL(required("PORTO_VERIFY_TARGET_URL"));
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) throw new Error("PORTO_VERIFY_TARGET_URL must use HTTPS.");
  const clientId = env.PORTO_VERIFY_CLIENT_ID?.trim();
  const clientSecret = env.PORTO_VERIFY_CLIENT_SECRET?.trim();
  return {
    target: url.origin,
    email: required("PORTO_OWNER_EMAIL").toLowerCase(),
    password: required("PORTO_OWNER_PASSWORD"),
    logoutUrl: env.PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS?.split(",").map((entry) => entry.trim()).find(Boolean),
    client: clientId && clientSecret ? { client_id: clientId, client_secret: clientSecret } : undefined,
  };
}

const random = (bytes = 32) => randomBytes(bytes).toString("base64url");

export function disposableAccount(group) {
  return { name: disposableName, email: `porto-deploy-check-${randomUUID()}@example.com`, password: random(24), group };
}

export function selectDisposable(users, emails) {
  return users.filter((user) => emails.has(user.email)).map((user) => user.id);
}

export function readCallback(location, expectedUri, state, issuer) {
  if (!location?.startsWith(`${expectedUri}?`)) return undefined;
  const params = new URL(location).searchParams;
  if (params.get("state") !== state || (params.has("iss") && params.get("iss") !== issuer)) return undefined;
  return params.get("code") ?? undefined;
}

export function isSignInRedirect(location, target) {
  if (!location) return false;
  const url = new URL(location, target);
  return url.origin === target && url.pathname === "/sso/sign-in";
}

export function leaksTo(location, uri, target) {
  return Boolean(location) && new URL(location, target).origin === new URL(uri).origin;
}

export function exactlyOneSucceeded(statuses, success, rejection) {
  return statuses.length === 2 && statuses.includes(success) && statuses.includes(rejection);
}

export const pkceChallenge = (verifier) => createHash("sha256").update(verifier).digest("base64url");

export async function verifyIdToken(token, keys, { issuer, clientId, nonce, subject }) {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ["RS256"], issuer, audience: clientId, subject, requiredClaims: ["exp", "iat", "sub"],
  });
  if (payload.nonce !== nonce) throw new Error("Unexpected ID token nonce.");
  return payload;
}

// Its messages are written here and are safe to print; other errors may quote secrets.
class CheckError extends Error {}

function ensure(condition, message) {
  if (!condition) throw new CheckError(message);
}

function createRun(config, send) {
  const results = [];
  const emails = new Set();
  const uncached = [];
  const record = (status, name, detail) => results.push({ status, name, detail });

  async function api(method, path, { token, body, raw } = {}) {
    const response = await send(`${config.target}${path}`, {
      method, redirect: "manual", signal: AbortSignal.timeout(30_000),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body || raw ? { "content-type": "application/json" } : {}),
      },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const cacheControl = response.headers.get("cache-control") ?? "";
    if (path.startsWith("/api/") && !cacheControl.includes("no-store")) uncached.push(`${method} ${response.status}`);
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = undefined;
    }
    return { status: response.status, data };
  }

  return {
    results, emails, uncached, api, record,
    check(name, condition, detail) {
      record(condition ? "pass" : "fail", name, condition ? undefined : detail);
      return Boolean(condition);
    },
    async section(name, work) {
      try {
        await work();
      } catch (error) {
        record("fail", `${name} did not finish`, error instanceof CheckError ? error.message : error?.name);
      }
    },
    login(email, password) {
      return api("POST", "/api/admin/auth/login", { body: { email, password } });
    },
    async create(token, group) {
      const account = disposableAccount(group);
      emails.add(account.email);
      const response = await api("POST", "/api/admin/users", { token, body: account });
      ensure(response.status === 201, `Creating a disposable ${group} returned ${response.status}.`);
      return { ...account, id: response.data.user.id };
    },
  };
}

async function loginChecks(run, config) {
  const login = await run.login(config.email, config.password);
  if (!run.check("Owner login returns 200 with a Bearer token",
    login.status === 200 && login.data?.tokenType === "Bearer" && login.data.accessToken, `status ${login.status}`)) return undefined;
  const wrong = await run.login(config.email, random(24));
  run.check("One wrong password returns 401", wrong.status === 401, `status ${wrong.status}`);
  const malformed = await run.api("POST", "/api/admin/auth/login", { raw: "{" });
  run.check("Malformed JSON returns 400", malformed.status === 400, `status ${malformed.status}`);
  return login.data.accessToken;
}

async function accountChecks(run, token) {
  const account = await run.create(token, "member");
  run.check("Account creation returns 201", true);
  const path = `/api/admin/users/${encodeURIComponent(account.id)}`;
  const read = await run.api("GET", path, { token });
  run.check("Created account is readable with public fields only",
    read.status === 200 && read.data.user.email === account.email
    && Object.keys(read.data.user).sort().join() === "email,group,id,name", `status ${read.status}`);
  const name = `${disposableName} (patched)`;
  const patched = await run.api("PATCH", path, { token, body: { name } });
  run.check("Account update returns 200", patched.status === 200 && patched.data.user.name === name, `status ${patched.status}`);
  const duplicate = await run.api("POST", "/api/admin/users", { token, body: { ...disposableAccount("member"), email: account.email } });
  run.check("Duplicate email returns 409", duplicate.status === 409, `status ${duplicate.status}`);

  const raced = disposableAccount("member");
  run.emails.add(raced.email);
  const statuses = (await Promise.all([0, 1].map(() => run.api("POST", "/api/admin/users", { token, body: raced }))))
    .map((response) => response.status);
  run.check("Simultaneous creations with one email yield one 201 and one 409",
    exactlyOneSucceeded(statuses, 201, 409), `statuses ${statuses.join(", ")}`);

  const removed = await run.api("DELETE", path, { token });
  run.check("Account deletion returns 204", removed.status === 204, `status ${removed.status}`);
  const gone = await run.api("GET", path, { token });
  run.check("Deleted account returns 404", gone.status === 404, `status ${gone.status}`);
}

async function authorizationChecks(run, config, token) {
  const member = await run.create(token, "member");
  const denied = await run.login(member.email, member.password);
  run.check("A member gets no admin token", denied.status === 403 && !denied.data?.accessToken, `status ${denied.status}`);

  const admin = await run.create(token, "community_admin");
  const login = await run.login(admin.email, admin.password);
  ensure(login.status === 200, `Community admin login returned ${login.status}.`);
  const adminToken = login.data.accessToken;
  const list = await run.api("GET", "/api/admin/users", { token: adminToken });
  run.check("A community_admin lists accounts without owners",
    list.status === 200 && !list.data.users.some((user) => user.group === "owner"), `status ${list.status}`);
  const itself = await run.api("DELETE", `/api/admin/users/${encodeURIComponent(admin.id)}`, { token: adminToken });
  run.check("Self-deletion returns 403", itself.status === 403, `status ${itself.status}`);

  const demoted = await run.api("PATCH", `/api/admin/users/${encodeURIComponent(admin.id)}`, { token, body: { group: "member" } });
  ensure(demoted.status === 200, `Demoting the disposable admin returned ${demoted.status}.`);
  const next = await run.api("GET", "/api/admin/users", { token: adminToken });
  run.check("A demoted community_admin gets 403 on the next request", next.status === 403, `status ${next.status}`);
  // The logout URL is not allowlisted, so no client can be created even if authorization were broken.
  const registration = {
    name: clientName, redirectUris: [redirectUri], allowedScopes: ["openid"],
    backchannelLogoutUri: "https://porto-deploy-check.invalid/logout",
  };
  const refused = await run.api("POST", "/api/admin/oidc/clients", { token: adminToken, body: registration });
  run.check("A demoted admin cannot register a client (403)", refused.status === 403, `status ${refused.status}`);
  const anonymous = await run.api("POST", "/api/admin/oidc/clients", { body: registration });
  run.check("Client registration without a token returns 401", anonymous.status === 401, `status ${anonymous.status}`);

  const deleted = await run.api("DELETE", `/api/admin/users/${encodeURIComponent(admin.id)}`, { token });
  ensure(deleted.status === 204, `Deleting the disposable admin returned ${deleted.status}.`);
  const stale = await run.api("GET", "/api/admin/users", { token: adminToken });
  run.check("A deleted account's token returns 401", stale.status === 401, `status ${stale.status}`);
}

async function registerClient(run, config, token) {
  if (config.client) {
    run.record("skip", "Client registration", "reusing the client from PORTO_VERIFY_CLIENT_ID");
    return config.client;
  }
  if (!config.logoutUrl) {
    run.record("skip", "Client registration", "PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS is empty");
    return undefined;
  }
  const response = await run.api("POST", "/api/admin/oidc/clients", {
    token,
    body: {
      name: clientName, redirectUris: [redirectUri], allowedScopes: ["openid", "email", "profile"],
      backchannelLogoutUri: config.logoutUrl,
    },
  });
  const ok = run.check("Client registration returns 201 with a secret",
    response.status === 201 && response.data?.client_id && response.data.client_secret,
    `status ${response.status}; 400 means the target rejects the local logout URL`);
  return ok ? response.data : undefined;
}

async function ssoChecks(run, config, token, browser, send) {
  const { target } = config;
  const discovery = await run.api("GET", "/.well-known/openid-configuration");
  ensure(discovery.status === 200 && discovery.data.issuer === target, "Discovery issuer does not match the target.");
  const metadata = discovery.data;
  const jwks = await run.api("GET", new URL(metadata.jwks_uri).pathname);
  ensure(jwks.status === 200, `JWKS returned ${jwks.status}.`);
  const keys = createLocalJWKSet(jwks.data);
  const account = await run.create(token, "member");

  const client = await registerClient(run, config, token);
  if (!client) {
    run.record("skip", "SSO flow", "no confidential client available");
    return;
  }
  run.clientId = client.client_id;

  const verifier = random(48);
  const authorization = (redirect = redirectUri) => {
    const state = random();
    const nonce = random();
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: client.client_id, redirect_uri: redirect, response_type: "code", scope: "openid", state, nonce,
      code_challenge: pkceChallenge(verifier), code_challenge_method: "S256",
    }).toString();
    return { url: url.href, state, nonce };
  };
  // Reads the redirect with the context's cookies, without following it.
  const locationOf = async (context, url) => {
    const response = await context.request.get(url, { headers: { accept: "text/html" }, maxRedirects: 0 });
    return { status: response.status(), location: response.headers().location ?? null };
  };
  const exchange = async (code) => {
    const response = await send(metadata.token_endpoint, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}` },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri }),
    });
    return { status: response.status, data: await response.json().catch(() => undefined) };
  };
  const validate = async (response, nonce) => {
    const tokens = response?.status === 200 ? response.data : undefined;
    ensure(tokens?.id_token && tokens.access_token, `No tokens issued (status ${response?.status}).`);
    const claims = await verifyIdToken(tokens.id_token, keys, {
      issuer: target, clientId: client.client_id, nonce, subject: account.id,
    }).catch(() => {
      throw new CheckError("ID token validation failed.");
    });
    run.check("ID token has a valid signature, iss, aud, exp, nonce and sub, and no group claim",
      claims.group === undefined && typeof claims.sid === "string", "unexpected claims");
    return { claims, accessToken: tokens.access_token };
  };

  const anonymous = await browser.newContext();
  const unregistered = await locationOf(anonymous, authorization(unregisteredUri).url);
  run.check("An unregistered redirect URI is not redirected to",
    !leaksTo(unregistered.location, unregisteredUri, target), `status ${unregistered.status}`);

  const context = await browser.newContext();
  const page = await context.newPage();
  const first = authorization();
  await page.goto(first.url);
  ensure(isSignInRedirect(page.url(), target), "Authorization did not lead to the sign-in page.");
  await page.locator("input[type=email]").fill(account.email);
  await page.locator("input[autocomplete=current-password]").fill(account.password);
  const returned = page.waitForRequest((request) => request.url().startsWith(`${redirectUri}?`), { timeout: 30_000 })
    .catch(() => undefined);
  await page.locator("button[type=submit]").click();
  const callback = await returned;
  if (!callback) {
    const shown = await page.locator("form p[aria-live]").textContent({ timeout: 2000 }).catch(() => "");
    throw new CheckError(`Sign-in did not return to the client. Page message: ${shown || "(none)"}`);
  }
  const code = readCallback(callback.url(), redirectUri, first.state, target);
  ensure(code, "The callback lacked a code or had an unexpected state or issuer.");
  run.check("Browser sign-in returns an authorization code with state", true);
  // Redeemed once: Porto revokes a replayed code's tokens, which would break the UserInfo check.
  const session = await validate(await exchange(code), first.nonce);

  const userinfo = await send(metadata.userinfo_endpoint, {
    headers: { authorization: `Bearer ${session.accessToken}` }, signal: AbortSignal.timeout(30_000),
  });
  const profile = userinfo.status === 200 ? await userinfo.json() : {};
  run.check("UserInfo returns only the subject for the openid scope",
    profile.sub === account.id && Object.keys(profile).join() === "sub", `status ${userinfo.status}`);
  const asAdmin = await run.api("GET", "/api/admin/users", { token: session.accessToken });
  run.check("An OIDC access token is not an admin credential (401)", asAdmin.status === 401, `status ${asAdmin.status}`);

  const second = authorization();
  const reused = await locationOf(context, second.url);
  const reusedCode = readCallback(reused.location, redirectUri, second.state, target);
  ensure(reusedCode, `The session was not reused without a prompt (status ${reused.status}).`);
  run.check("The session is reused without a second prompt", true);
  const responses = await Promise.all([exchange(reusedCode), exchange(reusedCode)]);
  const statuses = responses.map((response) => response.status);
  run.check("Concurrent redemptions of one code yield exactly one success",
    exactlyOneSucceeded(statuses, 200, 400) || exactlyOneSucceeded(statuses, 200, 401), `statuses ${statuses.join(", ")}`);
  const again = await validate(responses.find((response) => response.status === 200), second.nonce);
  run.check("Reused session keeps the same sid", again.claims.sid === session.claims.sid, "sid changed");

  const cookies = await context.cookies(target);
  const signOut = await context.request.post(`${target}/oauth/sign-out`, { headers: { origin: target }, maxRedirects: 0 });
  run.check("Sign-out returns 200", signOut.status() === 200, `status ${signOut.status()}`);
  // Replay the old cookie, so this tests revocation rather than the browser forgetting it.
  const replay = await browser.newContext();
  await replay.addCookies(cookies);
  const after = await locationOf(replay, authorization().url);
  run.check("The previous session cannot be reused after sign-out",
    cookies.length > 0 && isSignInRedirect(after.location, target), `status ${after.status}`);
}

async function cleanup(run, token) {
  const list = async () => {
    const users = [];
    let cursor;
    do {
      const query = new URLSearchParams({ limit: "100", ...(cursor ? { cursor } : {}) });
      const response = await run.api("GET", `/api/admin/users?${query}`, { token });
      ensure(response.status === 200, `Listing for cleanup returned ${response.status}.`);
      users.push(...response.data.users);
      cursor = response.data.nextCursor;
    } while (cursor);
    return selectDisposable(users, run.emails);
  };
  for (const id of await list()) await run.api("DELETE", `/api/admin/users/${encodeURIComponent(id)}`, { token });
  const left = await list();
  run.check("Every disposable account was deleted", !left.length, `remaining ids: ${left.join(", ")}`);
}

/**
 * @param {ReturnType<typeof readConfig>} config
 * @param {{ fetch?: typeof fetch, launchBrowser?: () => Promise<any> }} [deps]
 */
export async function verifyDeployment(config, { fetch: send = fetch, launchBrowser } = {}) {
  const run = createRun(config, send);
  let token;
  await run.section("Admin login", async () => {
    token = await loginChecks(run, config);
  });
  if (token) {
    try {
      await run.section("Account writes", () => accountChecks(run, token));
      await run.section("Authorization", () => authorizationChecks(run, config, token));
      if (launchBrowser) {
        await run.section("SSO", async () => {
          // Launch first: without a browser there is no reason to register a client.
          const browser = await launchBrowser();
          try {
            await ssoChecks(run, config, token, browser, send);
          } finally {
            await browser.close();
          }
        });
      } else {
        run.record("skip", "SSO flow", "no browser available");
      }
    } finally {
      await run.section("Cleanup", () => cleanup(run, token));
    }
  }
  run.check("API responses set Cache-Control: no-store", !run.uncached.length, run.uncached.join(", "));
  return { results: run.results, clientId: run.clientId };
}

async function main() {
  const config = readConfig(process.env);
  const directory = process.env.PORTO_VERIFY_PLAYWRIGHT_DIR;
  let playwright;
  try {
    playwright = createRequire(directory ? join(directory, "package.json") : import.meta.url)("playwright");
  } catch {
    console.log("Playwright not found; set PORTO_VERIFY_PLAYWRIGHT_DIR to run the SSO checks.");
  }
  const { results, clientId } = await verifyDeployment(config, {
    launchBrowser: playwright && (() => playwright.chromium.launch()),
  });
  console.log(`Target: ${config.target}`);
  for (const { status, name, detail } of results) {
    console.log(`${status.toUpperCase()}  ${name}${detail ? ` (${detail})` : ""}`);
  }
  if (clientId) console.log(`Client used: ${clientId}`);
  console.log("Not exercised: the last-owner rule (covered by local tests only).");
  if (results.some((result) => result.status === "fail")) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Configuration errors are written here and safe; anything else is reported by name only.
    console.error(error.message.startsWith("Missing PORTO_") || error.message.includes("PORTO_VERIFY") ? error.message : error.name);
    process.exitCode = 1;
  });
}
