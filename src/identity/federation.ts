import { randomBytes, randomUUID } from "node:crypto";
import { parseCookies } from "better-auth/cookies";
import { and, asc, eq, gt, inArray, ne, sql, type SQL } from "drizzle-orm";
import { entitlements, type Entitlement } from "../access/entitlements";
import { oauthClientAccessResource } from "../access/schema";
import { errorCategory, errorDetails, log, withSensitiveValues } from "../logging";
import { recordAuthEvent } from "./audit";
import {
  createClientManagement, logoutUrlNotPermitted, recordClientEvent, requireApplicationResources, type SignInTarget,
} from "./client-management";
import type { Database, WriteTransaction } from "./database";
import { federationAuth, hashClientSecret } from "./federation-auth";
import { oauthClient, oauthClientResource, oauthResource, session as sessions } from "./federation-schema";
import { clientInput, loginInput } from "./input";
import { returnPath } from "./return-path";
import { createFactors, type Locked, type Proof } from "../mfa/factors";
import { pendingCookie } from "../mfa/sign-in-plugin";
import { authEvents, user } from "./schema";
import { actorGroup, type AuthConfig, IdentityError } from "./service";
import { mcpScope, type McpOAuth } from "./mcp-oauth";

type Config = AuthConfig & { logoutUrls: string[]; mcp?: McpOAuth };
type Registration = typeof clientInput._output;
type LogoutTarget = { userId: string; sessionId: string; clientId: string; metadata: unknown };
const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";
const aliases = {
  "/oauth/authorize": "/oauth/oauth2/authorize",
  "/oauth/token": "/oauth/oauth2/token",
  "/oauth/userinfo": "/oauth/oauth2/userinfo",
  "/oauth/jwks.json": "/oauth/jwks",
} as const;
const operations = new Map([
  ["GET /oauth/oauth2/authorize", "oidc.authorize"],
  ["POST /oauth/oauth2/token", "oidc.token_exchange"],
  ["GET /oauth/oauth2/userinfo", "oidc.userinfo"],
  ["GET /oauth/jwks", "oidc.jwks"],
  ["GET /oauth/oauth2/end-session", "oidc.end_session"],
  ["POST /oauth/oauth2/end-session", "oidc.end_session"],
  ["POST /oauth/oauth2/end-session/confirm", "oidc.confirm_logout"],
  ["POST /oauth/sign-out", "oidc.sign_out"],
]);

function oidcEndpoint(request: Request) {
  const url = new URL(request.url);
  const target = (aliases as Partial<Record<string, string>>)[url.pathname];
  const route = target ?? url.pathname;
  return { url, target, route, operation: operations.get(`${request.method} ${route}`) };
}

export const secondFactorPage = "/sso/second-factor";

export type SecondStep =
  // `setCookie` is a Set-Cookie header value: give it to the browser, then navigate to `redirectTo`.
  | { status: "ok"; redirectTo: string; setCookie: string }
  | { status: "invalid_code" }
  // The password is needed again: too long, too many wrong codes, or the application's request expired.
  | { status: "restart"; reason: "expired" | "attempts" }
  | Locked;

export const oidcOperation = (request: Request) => oidcEndpoint(request).operation ?? "oidc.unknown";

function noStore(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

// Sends the browser to an internal page with the cookies of an accepted step.
function redirect(location: string, accepted: Response) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const cookie of accepted.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export function createFederation(db: Database, config: Config, send = fetch) {
  const factors = createFactors(db, config.secret);
  const trusted = new Set(config.logoutUrls);
  const auth = federationAuth(db, config, {
    session: { delete: { async after(session, ctx) {
      if (!ctx?.path || !["/sign-out", "/oauth2/end-session", "/oauth2/end-session/confirm"].includes(ctx.path)) return;
      await deliverSignOut(session);
    } } },
  });

  // Claiming the event ID first keeps each delivery to a single attempt.
  async function deliver(id: string, target: LogoutTarget, details?: Record<string, string>) {
    const { userId, sessionId, clientId, metadata } = target;
    const claimed = await db.insert(authEvents).values({
      id, occurredAt: new Date(), accountId: userId, sessionId, clientId,
      source: "sso", type: "client_sign_out", outcome: "pending", details,
    }).onConflictDoNothing().returning({ id: authEvents.id });
    if (!claimed.length) {
      log("debug", "oidc.logout_delivery_skipped", { reason: "already_claimed" });
      return;
    }
    let outcome: "success" | "failure" = "failure";
    let status: number | undefined;
    let reason = "receiver_not_allowed";
    let failure: unknown;
    const url = (metadata as { logoutUrl?: string } | null)?.logoutUrl;
    try {
      if (url && trusted.has(url)) {
        const now = Math.floor(Date.now() / 1000);
        const { token } = await auth.api.signJWT({ body: { payload: {
          iss: config.baseURL, aud: clientId, sub: userId, sid: sessionId,
          iat: now, exp: now + 120, jti: randomUUID(), events: { [logoutEvent]: {} },
        } } });
        const response = await send(url, {
          method: "POST", body: new URLSearchParams({ logout_token: token }),
          redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
        });
        status = response.status;
        reason = "receiver_rejected";
        if (response.status === 200 || response.status === 204) outcome = "success";
        await response.body?.cancel();
      }
    } catch (error) {
      failure = error;
      reason = errorCategory(error);
    }
    await db.update(authEvents).set({ outcome }).where(eq(authEvents.id, id));
    log(outcome === "success" ? "info" : "warn", "oidc.logout_delivery_completed", {
      outcome, status, reason: outcome === "failure" ? reason : undefined,
      hasConfiguredUrl: Boolean(url), urlTrusted: Boolean(url && trusted.has(url)),
      ...(outcome === "failure" && failure !== undefined ? { error: errorDetails(failure) } : {}),
    });
  }

  const signedIn = and(eq(authEvents.type, "federated_sign_in"), eq(authEvents.outcome, "success"));

  async function deliverSignOut(session: { id: string; userId: string }) {
    const clients = await db.selectDistinct({ clientId: oauthClient.clientId, metadata: oauthClient.metadata })
      .from(authEvents).innerJoin(oauthClient, eq(authEvents.clientId, oauthClient.clientId))
      .where(and(eq(authEvents.sessionId, session.id), signedIn));
    log("debug", "oidc.logout_targets_resolved", { count: clients.length });
    await Promise.all(clients.map((client) => deliver(`logout:${session.id}:${client.clientId}`,
      { ...client, userId: session.userId, sessionId: session.id })));
  }

  // Client sign-ins inside live Porto sessions, oldest first.
  const liveSignIns = (reader: Database | WriteTransaction, filter: SQL) => reader.select({
    userId: sessions.userId, sessionId: sessions.id, clientId: oauthClient.clientId, metadata: oauthClient.metadata,
    signInId: authEvents.id,
  }).from(authEvents)
    .innerJoin(sessions, eq(sessions.id, authEvents.sessionId))
    .innerJoin(oauthClient, eq(oauthClient.clientId, authEvents.clientId))
    .where(and(signedIn, gt(sessions.expiresAt, new Date()), filter))
    // Sign-in times have whole-second precision, so insertion order breaks ties.
    .orderBy(asc(authEvents.occurredAt), sql`${authEvents}.rowid`);

  // Keeps the last entry of each client in each session.
  const latest = (rows: SignInTarget[]) =>
    [...new Map(rows.map((row) => [`${row.sessionId}:${row.clientId}`, row])).values()];

  const sessionsOf = async (reader: Database | WriteTransaction, clientId: string) =>
    latest(await liveSignIns(reader, eq(authEvents.clientId, clientId)));

  // The latest sign-in of each linked client in each live session of an account that lost access.
  async function accessLossTargets(reader: Database | WriteTransaction, lost: Entitlement[]) {
    if (!lost.length) return [];
    const pairs = new Set(lost.map(({ userId, resourceId }) => `${userId}\n${resourceId}`));
    const signIns = await liveSignIns(reader,
      inArray(sessions.userId, [...new Set(lost.map(({ userId }) => userId))]));
    const links = await reader.select().from(oauthClientAccessResource)
      .where(inArray(oauthClientAccessResource.clientId, [...new Set(signIns.map(({ clientId }) => clientId))]));
    return latest(signIns).filter(({ userId, clientId }) =>
      links.some((link) => link.clientId === clientId && pairs.has(`${userId}\n${link.resourceId}`)));
  }

  // One attempt per client sign-in and kind of notice. A new sign-in starts a new client session to end.
  async function deliverToSignIns(
    targets: SignInTarget[], kind: "access" | "removed" | "mfa" | "password", reason: string,
  ) {
    log("debug", "oidc.logout_targets_resolved", { count: targets.length });
    const results = await Promise.allSettled(targets.map((target) =>
      deliver(`logout:${target.sessionId}:${target.clientId}:${kind}:${target.signInId}`, target, { reason })));
    for (const result of results) {
      if (result.status === "rejected") log("error", "oidc.logout_delivery_errored", { error: errorDetails(result.reason) });
    }
  }

  // The access change is already committed, so a failure here is only reported.
  const deliverAccessLoss = (targets: SignInTarget[]) => deliverToSignIns(targets, "access", "access_change");

  async function notifyAccessLost(lost: Entitlement[]) {
    try {
      await deliverAccessLoss(await accessLossTargets(db, lost));
    } catch (error) {
      log("error", "oidc.access_loss_notification_failed", { error: errorDetails(error) });
    }
  }

  // Ends the browser sessions of an account, all or all but one, and returns how to tell the clients,
  // once committed. A second factor reset is the default reason.
  async function prepareSessionEnd(
    tx: WriteTransaction, userId: string,
    { keep, kind = "mfa", reason = "mfa_reset" }: { keep?: string; kind?: "mfa" | "password"; reason?: string } = {},
  ) {
    const ended = and(eq(sessions.userId, userId), keep ? ne(sessions.id, keep) : undefined)!;
    const targets = latest(await liveSignIns(tx, ended));
    await tx.delete(sessions).where(ended);
    return () => deliverToSignIns(targets, kind, reason);
  }

  // A request to Porto's own Better Auth endpoints, carrying what the browser sent with the sign-in form.
  async function authRequest(request: Request, path: string, body: Record<string, unknown>) {
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json");
    headers.set("accept", "text/html");
    headers.delete("content-length");
    headers.delete("sec-fetch-mode");
    return auth.handler(new Request(`${config.baseURL}/oauth${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
  }

  async function pendingToken(headers: Headers) {
    const { name } = (await auth.$context).createAuthCookie(pendingCookie);
    const token = parseCookies(headers.get("cookie") ?? "").get(name);
    return { name, token: token?.split(".")[0] };
  }

  async function prepareAccountRemoval(tx: WriteTransaction, userId: string) {
    const targets = await accessLossTargets(tx, await entitlements(tx, { userId }));
    return () => deliverAccessLoss(targets);
  }

  const clients = createClientManagement(db, trusted, {
    sessionsOf, accessLossTargets, deliverAccessLoss,
    // A client gets this notice even after an access notice: that attempt may have failed.
    deliverRemoval: (targets, reason) => deliverToSignIns(targets, "removed", reason),
  });

  return {
    clients,
    notifyAccessLost,

    /** The Better Auth cookie session, read from the database without renewing the cookie. */
    async readSession(headers: Headers) {
      return auth.api.getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } });
    },
    prepareAccountRemoval,
    prepareSessionEnd,

    /** The sign-in that waits for a second factor: which application or internal path it returns to. */
    async pendingSignIn(headers: Headers) {
      const { token } = await pendingToken(headers);
      const pending = token ? await factors.readChallenge(token) : undefined;
      if (!pending) return { status: "none" as const };
      return {
        status: "pending" as const,
        clientId: new URLSearchParams(pending.oauthQuery ?? "").get("client_id"),
        returnTo: pending.returnTo,
      };
    },

    /** The second step of a browser sign-in. A session exists only if this returns `ok`. */
    async verifySecondFactor(request: Request, proof: Proof): Promise<SecondStep> {
      const { token } = await pendingToken(request.headers);
      const pending = token ? await factors.readChallenge(token) : undefined;
      if (!token || !pending) return { status: "restart", reason: "expired" };
      const response = await withSensitiveValues([proof.code, proof.recoveryCode, token], () => authRequest(request, "/sign-in/mfa", {
        token, code: proof.code, recoveryCode: proof.recoveryCode, oauth_query: pending.oauthQuery ?? undefined,
      }));
      log("debug", "auth.sso_provider_response", { status: response.status });
      // The application's signed request can expire before the code arrives. No code was consumed.
      if (response.status === 400) return { status: "restart", reason: "expired" };
      // Better Auth's own limit on sign-in paths, which it applies in production.
      if (response.status === 429) {
        return { status: "locked", retryAfterSeconds: Number(response.headers.get("x-retry-after")) || 10 };
      }
      const setCookie = response.headers.get("set-cookie") ?? "";
      const location = response.headers.get("location");
      // For an application's request the OAuth provider answers with its redirect instead of the result.
      if (!location) {
        if (!response.ok) throw new Error(`The second factor step failed with status ${response.status}.`);
        const result = await response.json() as SecondStep;
        if (result.status !== "ok") return result;
      }
      const redirectTo = location ?? returnPath(pending.returnTo);
      if (!redirectTo) throw new Error("The second factor step has no destination.");
      log("info", "auth.sso_signed_in", { status: response.status, secondFactor: true });
      const { name } = await pendingToken(request.headers);
      return { status: "ok", redirectTo, setCookie: `${setCookie}, ${name}=; Max-Age=0; Path=/; HttpOnly${name.startsWith("__Secure-") ? "; Secure" : ""}` };
    },

    async register(actorId: string, input: Registration) {
      const registration = await db.transaction(async (tx) => {
        await actorGroup(tx, actorId);
        if (!trusted.has(input.backchannelLogoutUri)) {
          log("debug", "oidc.client_registration_rejected", { reason: "logout_url_not_allowed" });
          throw logoutUrlNotPermitted();
        }
        const resource = input.resources?.[0];
        if (resource && resource !== config.mcp?.resource) {
          throw new IdentityError(400, "invalid_input", "The MCP resource is not permitted by this installation.");
        }
        const accessResourceIds = input.accessResourceIds ?? [];
        await requireApplicationResources(tx, accessResourceIds);
        const clientId = randomUUID();
        const clientSecret = randomBytes(32).toString("base64url");
        const now = new Date();
        await tx.insert(oauthClient).values({
          id: randomUUID(), clientId, clientSecret: hashClientSecret(clientSecret), name: input.name,
          redirectUris: input.redirectUris, scopes: input.allowedScopes, tokenEndpointAuthMethod: "client_secret_basic",
          applicationType: "web", grantTypes: ["authorization_code"], responseTypes: ["code"], requirePKCE: true,
          skipConsent: true, enableEndSession: true, subjectType: "public", postLogoutRedirectUris: input.postLogoutRedirectUris,
          // The ID token claim hook receives this metadata but not the client ID.
          metadata: { logoutUrl: input.backchannelLogoutUri, clientId }, createdAt: now, updatedAt: now,
        });
        if (accessResourceIds.length) {
          await tx.insert(oauthClientAccessResource)
            .values(accessResourceIds.map((resourceId) => ({ clientId, resourceId })));
        }
        if (resource) {
          await tx.insert(oauthResource).values({
            id: randomUUID(), identifier: resource, name: "MCP", allowedScopes: [mcpScope],
            accessTokenTtl: 300, signingAlgorithm: "RS256", createdAt: now, updatedAt: now,
          }).onConflictDoNothing({ target: oauthResource.identifier });
          await tx.insert(oauthClientResource).values({ id: randomUUID(), clientId, resourceId: resource, createdAt: now });
        }
        await recordClientEvent(tx, "client_registered", actorId, clientId);
        return { client_id: clientId, client_secret: clientSecret };
      }, { behavior: "immediate" });
      log("info", "oidc.client_registered", {
        redirectCount: input.redirectUris.length,
        postLogoutRedirectCount: input.postLogoutRedirectUris.length,
        scopeCount: input.allowedScopes.length,
      });
      return registration;
    },

    async discovery(request: Request) {
      const metadata = await auth.api.getOpenIdConfig({ request, asResponse: false });
      // Discovery describes only the surface Porto exposes.
      return Response.json({
        issuer: config.baseURL,
        jwks_uri: metadata.jwks_uri,
        end_session_endpoint: metadata.end_session_endpoint,
        authorization_endpoint: `${config.baseURL}/oauth/authorize`,
        token_endpoint: `${config.baseURL}/oauth/token`,
        userinfo_endpoint: `${config.baseURL}/oauth/userinfo`,
        scopes_supported: metadata.scopes_supported,
        response_types_supported: metadata.response_types_supported,
        response_modes_supported: metadata.response_modes_supported,
        grant_types_supported: metadata.grant_types_supported,
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        id_token_signing_alg_values_supported: metadata.id_token_signing_alg_values_supported,
        code_challenge_methods_supported: metadata.code_challenge_methods_supported,
        authorization_response_iss_parameter_supported: true,
        claims_supported: [...(metadata.claims_supported ?? []), "entitlements"],
        claims_parameter_supported: metadata.claims_parameter_supported,
        subject_types_supported: metadata.subject_types_supported,
        backchannel_logout_supported: true,
        backchannel_logout_session_supported: true,
      }, { headers: { "Cache-Control": "public, max-age=300" } });
    },

    async oauthDiscovery(request: Request) {
      const response = await this.discovery(request);
      const { issuer, authorization_endpoint, token_endpoint, jwks_uri, scopes_supported, response_types_supported,
        grant_types_supported, token_endpoint_auth_methods_supported, code_challenge_methods_supported } = await response.json();
      return Response.json({ issuer, authorization_endpoint, token_endpoint, jwks_uri, scopes_supported, response_types_supported,
        grant_types_supported, token_endpoint_auth_methods_supported, code_challenge_methods_supported,
        authorization_response_iss_parameter_supported: true,
      }, { headers: { "Cache-Control": "public, max-age=300" } });
    },

    async clientName(id: string | null) {
      if (!id) return null;
      const client = await db.select({ name: oauthClient.name }).from(oauthClient).where(eq(oauthClient.clientId, id)).get();
      return client?.name ?? null;
    },

    /**
     * The first step of a browser sign-in. Either an application started it (`oauth_query`) or it is direct
     * (`return_to`, see `returnPath`). An account with a second factor gets no session here: the response
     * redirects to the second step with a short-lived cookie that names the pending sign-in.
     */
    async signIn(request: Request, fields: Record<string, FormDataEntryValue>) {
      const input = loginInput.safeParse({ email: fields.email, password: fields.password });
      const query = typeof fields.oauth_query === "string" && fields.oauth_query ? fields.oauth_query : undefined;
      const returnTo = query === undefined ? returnPath(fields.return_to) : undefined;
      const destinationValid = query === undefined ? returnTo !== undefined : query.length <= 4096 && !fields.return_to;
      if (!input.success || !destinationValid) {
        log("debug", "auth.sso_input_rejected", {
          destinationValid,
          issues: input.success ? undefined : input.error.issues.map((issue) => ({
            path: issue.path.join("."), code: issue.code, message: issue.message,
          })),
        });
        return undefined;
      }
      log("debug", "auth.sso_credentials_check");
      const account = await db.select({ id: user.id }).from(user).where(eq(user.email, input.data.email)).get();
      const secondFactor = account ? Boolean(await factors.enabled(db, account.id)) : false;
      const response = await withSensitiveValues([input.data.password], () => authRequest(request,
        secondFactor ? "/sign-in/mfa-pending" : "/sign-in/email",
        { ...input.data, oauth_query: query, ...(secondFactor ? { return_to: returnTo } : {}) }));
      log("debug", "auth.sso_provider_response", { status: response.status });
      if (response.status === 401) {
        log("warn", "auth.sso_sign_in_rejected", { reason: "invalid_credentials", accountFound: Boolean(account) });
        await recordAuthEvent(db, { source: "sso", type: "porto_sign_in", outcome: "failure", accountId: account?.id });
      }
      if (!response.ok && response.status >= 400) return noStore(response);
      if (secondFactor) return redirect(secondFactorPage, response);
      log("info", "auth.sso_signed_in", { status: response.status });
      return returnTo ? redirect(returnTo, response) : noStore(response);
    },

    async handle(request: Request) {
      const { url, target, route, operation } = oidcEndpoint(request);
      if (!operation) return new Response(null, { status: 404 });
      function reject(error: string) {
        log("debug", "oidc.input_rejected", { reason: error });
        return Response.json({ error }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      if (route === "/oauth/oauth2/authorize") {
        const resources = url.searchParams.getAll("resource");
        if (resources.length && (resources.length !== 1 || resources[0] !== config.mcp?.resource)) return reject("invalid_target");
        const requestedScopes = url.searchParams.get("scope")?.split(/\s+/);
        if (resources.length ? requestedScopes?.join(" ") !== mcpScope : requestedScopes?.includes(mcpScope)) {
          return reject("invalid_scope");
        }
      }
      if (route === "/oauth/oauth2/token") {
        const body = await request.clone().formData().catch(() => null);
        if (!body) return reject("invalid_request");
        const resources = body.getAll("resource");
        if (resources.length && (resources.length !== 1 || resources[0] !== config.mcp?.resource)) return reject("invalid_target");
      }
      if (target) url.pathname = target;
      log("debug", "oidc.provider_dispatch");
      const response = await auth.handler(target ? new Request(url, request) : request);
      const location = response.headers.get("location");
      if (location && new URL(location, config.baseURL).href.startsWith(`${config.baseURL}/oauth/error?`)) {
        log("debug", "oidc.input_rejected", { reason: "invalid_request" });
        return Response.json({ error: "invalid_request" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      return route === "/oauth/jwks" ? response : noStore(response);
    },
  };
}
