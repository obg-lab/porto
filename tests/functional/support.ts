// HTTP helpers. Only the second factor, in mfa-support.ts, uses Porto directly. Nothing prints passwords,
// tokens, codes, or cookies.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { completeSecondFactor, withCode } from "./mfa-support";

export function setting(name: `PORTO_TEST_${string}`) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Run the functional tests with pnpm test:functional.`);
  return value;
}

export const origin = setting("PORTO_TEST_ORIGIN");
export const unique = () => randomUUID().slice(0, 8);
export const missingId = randomUUID();

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are what the tests are checking. */
export type Reply = { status: number; body: any; headers: Headers };

/**
 * One REST request. Every administrative response must forbid caching and carry a request ID, and every
 * error must use the Spec 001 format, which also keeps a missing route (an HTML 404) from passing as a 404.
 */
export async function api(method: string, path: string, options: { token?: string; body?: unknown } = {}): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${origin}${path}`, {
    method, headers, signal: AbortSignal.timeout(90_000),
    body: typeof options.body === "string" || options.body === undefined ? options.body : JSON.stringify(options.body),
  });
  const text = await response.text();
  const where = `${method} ${path} -> ${response.status}`;
  assert.equal(response.headers.get("cache-control"), "no-store", `${where}: Cache-Control must be no-store`);
  assert.ok(response.headers.get("x-request-id"), `${where}: X-Request-Id is missing`);
  if (response.status === 204) {
    assert.equal(text, "", `${where}: 204 must have no body`);
    return { status: 204, body: undefined, headers: response.headers };
  }
  const body = JSON.parse(text);
  if (response.status >= 400) {
    assert.equal(typeof body.error?.code, "string", `${where}: error.code is missing`);
    assert.equal(typeof body.error?.message, "string", `${where}: error.message is missing`);
  }
  return { status: response.status, body, headers: response.headers };
}

export function expectStatus(reply: Reply, status: number, code?: string, context = "") {
  const found = reply.body?.error?.code;
  assert.equal(reply.status, status, `${context} expected ${status}, got ${reply.status}${found ? ` (${found})` : ""}`);
  if (code) assert.equal(found, code, `${context} error code`);
  return reply.body;
}

/** Signs an administrator in, turning the second factor on first if the account has none. */
export function login(email: string, password: string): Promise<string> {
  return withCode(email, async (totp) => expectStatus(
    await api("POST", "/api/admin/auth/login", { body: { email, password, totp } }), 200, undefined, "login").accessToken);
}

export const ownerCredentials = () => ({
  email: setting("PORTO_TEST_OWNER_EMAIL"), password: setting("PORTO_TEST_OWNER_PASSWORD"),
});

let owner: Promise<string> | undefined;
export function ownerToken() {
  const { email, password } = ownerCredentials();
  return owner ??= login(email, password);
}

export async function ownerId() {
  const { email } = ownerCredentials();
  const reply = await api("GET", `/api/admin/users?q=${encodeURIComponent(email)}`, { token: await ownerToken() });
  return (expectStatus(reply, 200).users as { id: string; email: string }[]).find((user) => user.email === email)!.id;
}

export type Group = "owner" | "community_admin" | "member";
export type User = { id: string; name: string; email: string; password: string; group: Group };

export async function createUser(group: Group = "member", name = `User ${unique()}`, email = `${unique()}-${unique()}@example.test`): Promise<User> {
  const password = randomBytes(18).toString("base64url");
  const body = { name, email, password, group };
  const reply = await api("POST", "/api/admin/users", { token: await ownerToken(), body });
  return { ...expectStatus(reply, 201, undefined, "create user").user, password };
}

export async function communityAdmin() {
  const user = await createUser("community_admin");
  return { ...user, token: await login(user.email, user.password) };
}

/** A token issued to an administrator who has since been demoted: the only way a member can present one. */
export async function memberToken() {
  const user = await communityAdmin();
  expectStatus(await api("PATCH", `/api/admin/users/${user.id}`, { token: await ownerToken(), body: { group: "member" } }), 200);
  return user.token;
}

export const resourceInput = (overrides: Record<string, unknown> = {}) => ({
  key: `resource-${unique()}`, name: `Resource ${unique()}`, type: "application", ...overrides,
});

export async function createResource(overrides: Record<string, unknown> = {}) {
  const reply = await api("POST", "/api/admin/resources", { token: await ownerToken(), body: resourceInput(overrides) });
  return expectStatus(reply, 201, undefined, "create resource").resource as {
    id: string; key: string; name: string; type: string; url?: string | null; audience?: string | null;
  };
}

export async function createMemberGroup(name = `Group ${unique()}`) {
  const reply = await api("POST", "/api/admin/member-groups", { token: await ownerToken(), body: { name } });
  return expectStatus(reply, 201, undefined, "create member group").memberGroup as { id: string; name: string };
}

export async function addMember(memberGroupId: string, userId: string) {
  const reply = await api("PUT", `/api/admin/member-groups/${memberGroupId}/members/${userId}`, { token: await ownerToken() });
  expectStatus(reply, 204, undefined, "add member");
}

export async function createGrant(resourceId: string, target: { userId: string } | { memberGroupId: string }) {
  const reply = await api("POST", "/api/admin/grants", { token: await ownerToken(), body: { resourceId, ...target } });
  return expectStatus(reply, 201, undefined, "create grant").grant as {
    id: string; resourceId: string; userId?: string | null; memberGroupId?: string | null;
  };
}

export async function deleteGrant(id: string) {
  expectStatus(await api("DELETE", `/api/admin/grants/${id}`, { token: await ownerToken() }), 204, undefined, "delete grant");
}

export async function accessOf(userId: string, resourceId: string) {
  const reply = await api("GET", `/api/admin/users/${userId}/access`, { token: await ownerToken() });
  const entry = (expectStatus(reply, 200, undefined, "read access").access as {
    resource: { id: string; key: string; name: string }; entitled: boolean; reasons: any[];
  }[]).find((item) => item.resource.id === resourceId);
  assert.ok(entry, "access lists every resource");
  return entry;
}

export const redirectUri = "https://app.example.test/callback";

export async function registerClient(overrides: Record<string, unknown> = {}) {
  const reply = await api("POST", "/api/admin/oidc/clients", {
    token: await ownerToken(),
    body: {
      name: `Client ${unique()}`, redirectUris: [redirectUri], allowedScopes: ["openid"],
      backchannelLogoutUri: "https://app.example.test/logout", ...overrides,
    },
  });
  const { client_id: id, client_secret: secret } = expectStatus(reply, 201, undefined, "register client");
  return { id: id as string, secret: secret as string };
}
export type Client = Awaited<ReturnType<typeof registerClient>>;

/** A client that receives the entitlements of the given resources. */
export const entitlementClient = (resourceIds: string[], overrides: Record<string, unknown> = {}) =>
  registerClient({ allowedScopes: ["openid", "entitlements"], accessResourceIds: resourceIds, ...overrides });

const unescapeHtml = (value: string) => value.replaceAll("&quot;", "\"").replaceAll("&#x27;", "'")
  .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** One browser session: a cookie jar that signs in through the real sign-in page, without JavaScript. */
export function browser(credentials: { email: string; password: string }) {
  const jar = new Map<string, string>();
  // Not fetch: it forces `sec-fetch-mode: cors`, and Porto only redirects what looks like a browser navigation.
  async function send(url: string, init: RequestInit = {}) {
    const request = new Request(new URL(url, origin), init);
    const body = init.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    const response = await new Promise<Response>((done, fail) => {
      httpRequest(request.url, {
        method: request.method, signal: AbortSignal.timeout(90_000),
        headers: {
          ...Object.fromEntries(request.headers), accept: "text/html", "sec-fetch-mode": "navigate",
          cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
          ...(body ? { "content-length": body.length } : {}),
        },
      }, (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on("data", (chunk) => chunks.push(chunk));
        incoming.on("end", () => {
          const headers = new Headers();
          for (let i = 0; i < incoming.rawHeaders.length; i += 2) headers.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
          const status = incoming.statusCode!;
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

  async function submit(page: string) {
    const response = await send(page);
    assert.equal(response.status, 200, "sign-in page");
    const html = await response.text();
    const form = new FormData();
    for (const [input] of html.matchAll(/<input[^>]*>/g)) {
      const name = /\sname="([^"]*)"/.exec(input)?.[1];
      if (name && /\stype="hidden"/.test(input)) form.set(name, unescapeHtml(/\svalue="([^"]*)"/.exec(input)?.[1] ?? ""));
    }
    assert.ok([...form.keys()].some((name) => name.startsWith("$ACTION")), "the sign-in page has no server action form");
    form.set("email", credentials.email);
    form.set("password", credentials.password);
    const answer = await send(page, { method: "POST", headers: { origin }, body: form });
    if (!answer.headers.get("location")?.endsWith("/sso/second-factor")) return answer;
    const step = await completeSecondFactor(credentials.email, [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    assert.equal(step.status, "ok", "second factor");
    assert.ok(step.status === "ok");
    for (const cookie of step.setCookie.split(/,(?=\s*[\w.-]+=)/)) {
      const [pair] = cookie.trim().split(";");
      const index = pair.indexOf("=");
      jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return new Response(null, { status: 303, headers: { location: step.redirectTo } });
  }

  return {
    send,
    /** Runs an authorization request up to the redirect back to the client, signing in only if asked to. */
    async authorize(client: Client, parameters: Record<string, string> = {}) {
      const verifier = randomBytes(32).toString("base64url");
      const state = unique();
      const query = new URLSearchParams({
        client_id: client.id, redirect_uri: redirectUri, response_type: "code", scope: "openid", state,
        nonce: unique(), code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256", ...parameters,
      });
      let response = await send(`/oauth/authorize?${query}`);
      let location = response.headers.get("location");
      const prompted = Boolean(location && new URL(location, origin).pathname === "/sso/sign-in");
      if (location && prompted) {
        response = await submit(location);
        location = response.headers.get("location");
      }
      assert.ok(location?.startsWith(redirectUri), `authorization did not return to the client (HTTP ${response.status})`);
      const callback = new URL(location!);
      if (callback.searchParams.has("code")) assert.equal(callback.searchParams.get("state"), state);
      return {
        prompted, verifier, nonce: query.get("nonce")!,
        code: callback.searchParams.get("code"), error: callback.searchParams.get("error"),
        issuer: callback.searchParams.get("iss"),
      };
    },
  };
}
export type Browser = ReturnType<typeof browser>;

export async function exchange(client: Client, code: string, verifier: string, extra: Record<string, string> = {}) {
  const response = await fetch(`${origin}/oauth/token`, {
    method: "POST", signal: AbortSignal.timeout(90_000),
    headers: { authorization: `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString("base64")}` },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirectUri, ...extra,
    }),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}

export const keys = createRemoteJWKSet(new URL(`${origin}/oauth/jwks`));
export const verify = async (token: string, audience: string) =>
  (await jwtVerify(token, keys, { issuer: origin, audience, algorithms: ["RS256"] })).payload;

/** The whole Authorization Code flow with PKCE, returning the verified ID token claims. */
export async function signInTo(session: Browser, client: Client, scope = "openid entitlements") {
  const authorization = await session.authorize(client, { scope });
  assert.equal(authorization.error, null, "authorization error");
  const { status, body } = await exchange(client, authorization.code!, authorization.verifier);
  assert.equal(status, 200, `token exchange: ${body.error ?? status}`);
  const claims = await verify(body.id_token, client.id);
  assert.equal(claims.nonce, authorization.nonce);
  return { claims, accessToken: body.access_token as string, prompted: authorization.prompted };
}

export async function userInfo(accessToken: string) {
  const response = await fetch(`${origin}/oauth/userinfo`, {
    headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(90_000),
  });
  assert.equal(response.status, 200, "UserInfo");
  assert.equal(response.headers.get("cache-control"), "no-store");
  return await response.json() as Record<string, unknown>;
}
