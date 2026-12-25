import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation } from "../src/identity/federation";
import { adminApi, clientRegistrationApi } from "../src/identity/http";
import { createIdentity } from "../src/identity/service";
import { user } from "../src/identity/schema";
import {
  disposableAccount, exactlyOneSucceeded, isSignInRedirect, leaksTo, pkceChallenge,
  readCallback, readConfig, selectDisposable, verifyDeployment, verifyIdToken,
} from "../scripts/verify-deployment.mjs";
import { adminLogin, currentCode } from "./mfa-support";

const env = {
  PORTO_VERIFY_TARGET_URL: "https://porto.example.test/",
  PORTO_OWNER_EMAIL: "owner@example.test",
  PORTO_OWNER_PASSWORD: "test-only-owner-password",
  PORTO_VERIFY_OWNER_CODE: "123456",
  PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS: "https://forum.example.test/logout, https://other.example.test/logout",
};

test("configuration comes from PORTO_ variables and names what is missing", () => {
  const config = readConfig(env);
  assert.equal(config.target, "https://porto.example.test");
  assert.equal(config.logoutUrl, "https://forum.example.test/logout");
  assert.equal(config.client, undefined);
  assert.deepEqual(readConfig({ ...env, PORTO_VERIFY_CLIENT_ID: "id", PORTO_VERIFY_CLIENT_SECRET: "s" }).client, { client_id: "id", client_secret: "s" });
  for (const name of ["PORTO_VERIFY_TARGET_URL", "PORTO_OWNER_EMAIL", "PORTO_OWNER_PASSWORD", "PORTO_VERIFY_OWNER_CODE"]) {
    assert.throws(() => readConfig({ ...env, [name]: "" }), new RegExp(name));
  }
  assert.throws(() => readConfig({ ...env, PORTO_VERIFY_TARGET_URL: "http://porto.example.test" }), /HTTPS/);
  assert.equal(readConfig({ ...env, PORTO_VERIFY_TARGET_URL: "http://localhost:3000" }).target, "http://localhost:3000");
});

test("disposable accounts are unique, recognizable and use example.com", () => {
  const first = disposableAccount("member");
  const second = disposableAccount("member");
  assert.equal(first.name, "Porto deploy check");
  assert.match(first.email, /^porto-deploy-check-[0-9a-f-]+@example\.com$/);
  assert.notEqual(first.email, second.email);
  assert.notEqual(first.password, second.password);
  assert.ok(first.password.length >= 12 && first.password.length <= 128);
});

test("only accounts created by this run are selected for cleanup", () => {
  const users = [
    { id: "1", email: "owner@example.test", name: "Porto deploy check" },
    { id: "2", email: "mine@example.com", name: "Porto deploy check" },
    { id: "3", email: "older-run@example.com", name: "Porto deploy check" },
  ];
  assert.deepEqual(selectDisposable(users, new Set(["mine@example.com"])), ["2"]);
});

test("redirects are classified without following them", () => {
  const redirect = "https://client.invalid/callback";
  const callback = `${redirect}?code=abc&state=s&iss=https%3A%2F%2Fporto.example.test`;
  assert.equal(readCallback(callback, redirect, "s", "https://porto.example.test"), "abc");
  assert.equal(readCallback(callback, redirect, "other", "https://porto.example.test"), undefined);
  assert.equal(readCallback(callback, redirect, "s", "https://elsewhere.test"), undefined);
  assert.equal(readCallback("https://evil.invalid/callback?code=abc&state=s", redirect, "s", "x"), undefined);
  assert.equal(readCallback(null, redirect, "s", "x"), undefined);
  assert.equal(isSignInRedirect("/sso/sign-in?sig=1", "https://porto.example.test"), true);
  assert.equal(isSignInRedirect(callback, "https://porto.example.test"), false);
  assert.equal(isSignInRedirect(null, "https://porto.example.test"), false);
  assert.equal(leaksTo(`${redirect}?error=x`, redirect, "https://porto.example.test"), true);
  assert.equal(leaksTo("/sso/sign-in?redirect_uri=https%3A%2F%2Fclient.invalid", redirect, "https://porto.example.test"), false);
  assert.equal(leaksTo(null, redirect, "https://porto.example.test"), false);
});

test("concurrency needs exactly one success and one clean rejection", () => {
  assert.equal(exactlyOneSucceeded([400, 201], 201, 409), false);
  assert.equal(exactlyOneSucceeded([409, 201], 201, 409), true);
  assert.equal(exactlyOneSucceeded([201, 201], 201, 409), false);
  assert.equal(exactlyOneSucceeded([201, 500], 201, 409), false);
});

test("PKCE uses the S256 challenge from RFC 7636", () => {
  assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("ID token validation checks signature, issuer, audience, expiry, nonce and subject", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
  const expected = { issuer: "https://porto.example.test", clientId: "client", nonce: "n", subject: "account" };
  const sign = (claims: Record<string, unknown> = {}, key = privateKey) => new SignJWT({
    iss: expected.issuer, aud: "client", sub: "account", nonce: "n", sid: "session",
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60, ...claims,
  }).setProtectedHeader({ alg: "RS256" }).sign(key);
  assert.equal((await verifyIdToken(await sign(), keys, expected)).sub, "account");
  const rejected = [
    { iss: "https://evil.test" }, { aud: "other" }, { sub: "other" }, { nonce: "other" },
    { exp: Math.floor(Date.now() / 1000) - 60 }, { exp: undefined },
  ];
  for (const claims of rejected) await assert.rejects(async () => verifyIdToken(await sign(claims), keys, expected));
  const other = await generateKeyPair("RS256");
  await assert.rejects(async () => verifyIdToken(await sign({}, other.privateKey), keys, expected));
});

async function deployment(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "porto-verify-"));
  const db = await openLocalDatabase(`file:${join(dir, "test.db")}`);
  t.after(async () => {
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const settings = { baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900 };
  const identity = createIdentity(db, settings);
  const owner = { name: "Owner", email: env.PORTO_OWNER_EMAIL, password: env.PORTO_OWNER_PASSWORD };
  await identity.seed(() => owner);
  const api = adminApi(identity);
  const config = readConfig({
    ...env, PORTO_VERIFY_TARGET_URL: settings.baseURL,
    PORTO_VERIFY_OWNER_CODE: await currentCode(db, settings, owner.email),
  });
  const federation = createFederation(db, { ...settings, logoutUrls: [config.logoutUrl!] }, async () => new Response(null, { status: 204 }));
  const register = clientRegistrationApi(identity, federation);
  const handle = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/.well-known/openid-configuration") return federation.discovery(request);
    if (pathname.startsWith("/oauth/")) return federation.handle(request);
    const [, , , resource, id, part] = pathname.split("/");
    if (resource === "auth") return api.login(request);
    if (resource === "oidc") return register(request);
    if (!id) return request.method === "GET" ? api.list(request) : api.create(request);
    if (part === "mfa") return api.resetMfa(request, id);
    return { GET: api.get, PATCH: api.edit, DELETE: api.remove }[request.method as "GET"](request, id);
  };
  const emails = async () => {
    const { accessToken } = await adminLogin(db, settings, identity, owner.email, owner.password);
    return (await identity.list(await identity.authenticate(`Bearer ${accessToken}`), { limit: 100 })).users.map((user) => user.email);
  };
  const ownerCode = () => currentCode(db, settings, owner.email);
  return { config, handle, emails, ownerCode, federation, db };
}

test("the administrative checks pass against the real handlers and clean up", async (t) => {
  const { config, handle, emails } = await deployment(t);
  const report = await verifyDeployment(config, { fetch: handle });
  assert.deepEqual(report.results.filter((result) => result.status === "fail"), []);
  assert.ok(report.results.some((result) => result.status === "skip" && result.name.startsWith("SSO")));
  assert.deepEqual(await emails(), [env.PORTO_OWNER_EMAIL]);
});

test("cleanup pages through the account list to find its disposable accounts", async (t) => {
  const { config, handle, emails, ownerCode, db } = await deployment(t);
  const at = new Date();
  // Sorted ahead of the disposable accounts, so those land on a later page.
  await db.insert(user).values(Array.from({ length: 101 }, (_, index) => ({
    id: `earlier-${index}`, name: "Earlier", email: `a-${index}@example.test`, createdAt: at, updatedAt: at,
  })));
  let patched = false;
  const report = await verifyDeployment(config, {
    async fetch(input, init) {
      if (init?.method === "PATCH" && !patched) {
        patched = true;
        throw new Error("network down");
      }
      return handle(input, init);
    },
  });
  assert.equal(report.results.some((result) => result.name === "Every disposable account was deleted" && result.status === "pass"), true);
  let cursor: string | null | undefined;
  const left: string[] = [];
  do {
    const login = await handle(`${config.target}/api/admin/auth/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: config.email, password: config.password, totp: await ownerCode() }),
    });
    const { accessToken } = await login.json();
    const page = await (await handle(`${config.target}/api/admin/users?limit=100${cursor ? `&cursor=${cursor}` : ""}`, {
      headers: { authorization: `Bearer ${accessToken}` },
    })).json();
    left.push(...page.users.map((item: { email: string }) => item.email));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(left.length, 102);
  assert.ok(!left.some((email) => email.startsWith("porto-deploy-check-")));
  assert.ok((await emails()).length);
});

test("a failure midway still deletes every disposable account and is reported", async (t) => {
  const { config, handle, emails } = await deployment(t);
  let patched = false;
  const report = await verifyDeployment(config, {
    async fetch(input, init) {
      if (init?.method === "PATCH" && !patched) {
        patched = true;
        throw new Error("network down");
      }
      return handle(input, init);
    },
  });
  assert.ok(report.results.some((result) => result.status === "fail"));
  assert.deepEqual(await emails(), [env.PORTO_OWNER_EMAIL]);
});

test("an account created despite a lost response is still cleaned up", async (t) => {
  const { config, handle, emails } = await deployment(t);
  let lost = false;
  await verifyDeployment(config, {
    async fetch(input, init) {
      const response = await handle(input, init);
      if (!lost && response.status === 201) {
        lost = true;
        throw new Error("connection reset");
      }
      return response;
    },
  });
  assert.equal(lost, true);
  assert.deepEqual(await emails(), [env.PORTO_OWNER_EMAIL]);
});

test("a rejected owner login stops after one attempt", async (t) => {
  const { config, handle } = await deployment(t);
  let requests = 0;
  const report = await verifyDeployment({ ...config, password: "not-the-owner-password" }, {
    async fetch(input, init) {
      requests += 1;
      return handle(input, init);
    },
  });
  assert.equal(requests, 1);
  assert.ok(report.results.some((result) => result.status === "fail"));
});

// Stands in for Chromium: same surface the script uses, backed by the real provider handlers.
function fakeBrowser(handle: (input: string, init?: RequestInit) => Promise<Response>, signIn: (url: string, fields: Record<string, string>) => Promise<Response>) {
  async function newContext() {
    let jar: { cookie: string }[] = [];
    const call = async (url: string, init: RequestInit) => {
      const response = await handle(url, { ...init, headers: { ...init.headers, cookie: jar.map((item) => item.cookie).join("; ") } });
      return { status: () => response.status, headers: () => Object.fromEntries(response.headers) };
    };
    return {
      request: {
        get: (url: string, options: { headers: Record<string, string> }) => call(url, { headers: options.headers }),
        post: (url: string, options: { headers: Record<string, string> }) => call(url, { method: "POST", headers: options.headers }),
      },
      cookies: async () => [...jar],
      addCookies: async (cookies: { cookie: string }[]) => { jar = [...cookies]; },
      async newPage() {
        let current = "";
        const filled: Record<string, string> = {};
        let requested: (request: { url: () => string }) => void = () => {};
        return {
          async goto(url: string) {
            const response = await handle(url, { headers: { accept: "text/html" } });
            current = new URL(response.headers.get("location")!, url).href;
          },
          url: () => current,
          waitForRequest: () => new Promise<{ url: () => string }>((resolve) => { requested = resolve; }),
          locator: (selector: string) => ({
            fill: async (value: string) => { filled[selector.includes("email") ? "email" : "password"] = value; },
            async click() {
              const response = await signIn(current, { ...filled, oauth_query: new URL(current).search.slice(1) });
              jar = response.headers.getSetCookie().map((value) => ({ cookie: value.split(";")[0] }));
              const location = response.headers.get("location")!;
              requested({ url: () => location });
            },
          }),
        };
      },
    };
  }
  return async () => ({ newContext, close: async () => {} });
}

test("the whole SSO check passes when a replayed code arrives after the winning exchange", async (t) => {
  const { config, handle, federation, emails } = await deployment(t);
  // Production ordering: the second redemption lands after the first, which revokes that code's tokens.
  let queue: Promise<unknown> = Promise.resolve();
  const send = (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith("/oauth/token")) return handle(input, init);
    const next = queue.then(() => handle(input, init));
    queue = next;
    return next;
  };
  const launchBrowser = fakeBrowser(handle, async (url, fields) =>
    (await federation.signIn(new Request(url, { method: "POST", headers: { origin: config.target } }), fields))!);
  const report = await verifyDeployment(config, { fetch: send, launchBrowser });
  assert.deepEqual(report.results.filter((result) => result.status === "fail"), []);
  assert.ok(report.clientId);
  assert.ok(report.results.some((result) => result.name === "The previous session cannot be reused after sign-out"));
  assert.deepEqual(await emails(), [env.PORTO_OWNER_EMAIL]);
});
