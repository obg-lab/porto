// Reference OpenID Connect relying party: a confidential client with a public page, a page that requires one
// entitlement, and a back-channel logout endpoint. Used by the local logout run and by the end-to-end tests.
// Sessions live in memory. Nothing here prints passwords, secrets, cookies, codes or tokens.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:https";
import { jwtVerify } from "jose";

const maxClaimAgeMs = 60 * 60 * 1000;
const random = () => randomBytes(32).toString("base64url");
const escapeHtml = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\"", "&quot;");
const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.length > 0;

/**
 * Validates a logout token as OpenID Connect Back-Channel Logout 1.0, section 2.6, requires.
 * `seen` maps accepted `jti` values to their expiry and is only written when every check passes.
 */
export async function verifyLogoutToken(token, { keys, issuer, clientId, seen, currentDate = new Date() }) {
  const { payload, protectedHeader } = await jwtVerify(token, keys, {
    algorithms: ["RS256"], issuer, audience: clientId, requiredClaims: ["iat", "exp", "jti"],
    maxTokenAge: 300, clockTolerance: 30, currentDate,
  });
  const { typ } = protectedHeader;
  // Explicit typing is only recommended, so a generic or absent typ is valid; another token kind is not.
  if (typ !== undefined && !["logout+jwt", "jwt"].includes(String(typ).toLowerCase().replace(/^application\//, ""))) {
    throw new Error("Unexpected typ.");
  }
  if (!isObject(payload.events) || !isObject(payload.events[logoutEvent])) throw new Error("Missing logout event.");
  for (const claim of ["sub", "sid"]) {
    if (payload[claim] !== undefined && !isText(payload[claim])) throw new Error(`Invalid ${claim}.`);
  }
  if (!payload.sub && !payload.sid) throw new Error("Missing sub and sid.");
  if ("nonce" in payload) throw new Error("A logout token must not contain a nonce.");
  if (!isText(payload.jti)) throw new Error("Invalid jti.");
  const now = currentDate.getTime() / 1000;
  for (const [jti, expiry] of seen) if (expiry + 30 < now) seen.delete(jti);
  if (seen.has(payload.jti)) throw new Error("Token replay.");
  seen.set(payload.jti, payload.exp);
  return payload;
}

/** Validates an ID token before any of its claims are used. */
export async function verifyIdToken(token, { keys, issuer, clientId, nonce, currentDate }) {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ["RS256"], issuer, audience: clientId, requiredClaims: ["sub", "sid", "exp", "iat"], currentDate,
  });
  if (payload.nonce !== nonce) throw new Error("Unexpected nonce.");
  if (!isText(payload.sub) || !isText(payload.sid)) throw new Error("Invalid sub or sid.");
  return payload;
}

const noStore = { "Cache-Control": "no-store" };
const invalidRequest = () => Response.json({ error: "invalid_request" }, { status: 400, headers: noStore });

/**
 * Local sessions keyed by the ID token's `sid`, and the back-channel endpoint that ends them.
 * @param {{ issuer: string, clientId: string, keys: any, currentDate?: Date }} options
 */
export function createRelyingParty({ issuer, clientId, keys, currentDate = undefined }) {
  const sessions = new Map();
  const seen = new Map();
  return {
    /** @param {{ sub: unknown, sid: unknown, entitlements?: unknown, accessToken?: string, checkedAt?: number }} session */
    startSession({ sub, sid, entitlements = undefined, accessToken = undefined, checkedAt = Date.now() }) {
      const id = randomUUID();
      sessions.set(id, { sub, sid, entitlements, accessToken, checkedAt });
      return id;
    },
    isActive: (id) => sessions.has(id),
    /** The claim as last received, whatever its shape. Only `access` may decide on it. */
    entitlements: (id) => sessions.get(id)?.entitlements,
    /**
     * "allowed", "denied" or "signed_out" for content that needs the exact key `entitlement`. A claim as old as
     * `freshnessMs` (at most 60 minutes) is read from UserInfo again; if that fails, the session ends.
     */
    async access(id, { entitlement, readUserInfo, freshnessMs = maxClaimAgeMs, now = Date.now }) {
      const session = sessions.get(id);
      if (!session) return "signed_out";
      const readAt = now();
      if (readAt - session.checkedAt >= Math.min(freshnessMs, maxClaimAgeMs)) {
        try {
          const info = await readUserInfo(session.accessToken);
          if (info.sub !== session.sub) throw new Error("UserInfo is for another subject.");
          Object.assign(session, { entitlements: info.entitlements, checkedAt: readAt });
        } catch {
          sessions.delete(id);
        }
        // A logout token can end the session while UserInfo is being read.
        if (!sessions.has(id)) return "signed_out";
      }
      const claim = session.entitlements;
      return Array.isArray(claim) && claim.every(isText) && claim.includes(entitlement) ? "allowed" : "denied";
    },
    async backchannel(request) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST", ...noStore } });
      if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return invalidRequest();
      const body = await request.text();
      const tokens = body.length > 16_384 ? [] : new URLSearchParams(body).getAll("logout_token");
      if (tokens.length !== 1) return invalidRequest();
      let claims;
      try {
        claims = await verifyLogoutToken(tokens[0], { keys, issuer, clientId, seen, currentDate });
      } catch {
        return invalidRequest();
      }
      for (const [id, session] of sessions) {
        const matches = claims.sid
          ? session.sid === claims.sid && (!claims.sub || session.sub === claims.sub)
          : session.sub === claims.sub;
        if (matches) sessions.delete(id);
      }
      return new Response(null, { status: 204, headers: noStore });
    },
  };
}

/** Serves one confidential OIDC client per application under /<name>/ on an HTTPS origin. */
export async function relyingPartyServer(tls, { port = 0 } = {}) {
  const apps = new Map();
  const server = createServer({ key: tls.key, cert: tls.cert }, async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url, origin);
      const [, name, route] = url.pathname.split("/");
      const receiver = [...apps.values()].find((app) => new URL(app.logoutUri).pathname === url.pathname);
      if (receiver) {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        receiver.deliveries.push(body);
        if (receiver.behavior === "timeout") return; // Never answers; the caller has to give up.
        if (receiver.behavior === "error") return outgoing.writeHead(500).end();
        const response = await receiver.party.backchannel(new Request(url, { method: incoming.method, headers: incoming.headers, body }));
        receiver.answers.push(response.status);
        return outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
      }
      const app = apps.get(name);
      if (!app) return outgoing.writeHead(404).end();
      const base = `/${name}/`;
      // By name: cookies are not scoped to a port, so Porto's arrive here too when both run on one host.
      const id = incoming.headers.cookie?.split("; ").find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1);
      const page = (status, title, body) => outgoing.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...noStore })
        .end(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}`);
      const signIn = `<a href="${base}login">Entrar</a>`;
      if (route === "") {
        const claim = app.party.isActive(id)
          ? `<p>Direitos: <code id="entitlements">${escapeHtml(JSON.stringify(app.party.entitlements(id)) ?? "ausentes")}</code></p>`
          : "<p>Você não entrou.</p>";
        return page(200, "Área pública", `${claim}${signIn} <a href="${base}protected">Área protegida</a>`);
      }
      if (route === "protected") {
        const decision = await app.party.access(id, {
          entitlement: app.requiredEntitlement, freshnessMs: app.freshnessMs,
          async readUserInfo(accessToken) {
            const response = await fetch(app.metadata.userinfo_endpoint, {
              headers: { authorization: `Bearer ${accessToken}` }, redirect: "error", signal: AbortSignal.timeout(60_000),
            });
            if (!response.ok) throw new Error("UserInfo failed.");
            return response.json();
          },
        });
        if (decision === "allowed") return page(200, "Área protegida", "<p>Conteúdo exclusivo.</p>");
        return page(decision === "denied" ? 403 : 401, "Acesso negado", `${signIn} <a href="${base}">Área pública</a>`);
      }
      if (route === "login") {
        const state = random();
        const flow = { nonce: random(), verifier: random() };
        app.flows.set(state, flow);
        const authorize = new URL(app.metadata.authorization_endpoint);
        authorize.search = new URLSearchParams({
          client_id: app.clientId, redirect_uri: app.redirectUri, response_type: "code", scope: app.scope, state,
          nonce: flow.nonce, code_challenge: createHash("sha256").update(flow.verifier).digest("base64url"),
          code_challenge_method: "S256",
        }).toString();
        return outgoing.writeHead(302, { Location: authorize.href }).end();
      }
      if (route === "callback") {
        const state = url.searchParams.get("state");
        const flow = app.flows.get(state);
        app.flows.delete(state);
        const code = url.searchParams.get("code");
        // The reason is shown to the person and never includes the code, a token or the state.
        const refuse = (status, reason) => page(status, "Não foi possível entrar", `<p id="reason">${escapeHtml(reason)}</p>${signIn}`);
        if (!flow) return refuse(400, "Solicitação de entrada desconhecida ou já usada.");
        if (url.searchParams.has("error")) return refuse(400, `O Porto recusou: ${url.searchParams.get("error")}`);
        if (!code || url.searchParams.get("iss") !== app.issuer) return refuse(400, "Resposta de autorização inválida.");
        const exchange = await fetch(app.metadata.token_endpoint, {
          method: "POST",
          headers: { authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}` },
          body: new URLSearchParams({
            grant_type: "authorization_code", code, code_verifier: flow.verifier, redirect_uri: app.redirectUri,
          }),
          redirect: "error", signal: AbortSignal.timeout(60_000),
        });
        if (!exchange.ok) return refuse(502, `Falha na troca do código (HTTP ${exchange.status}).`);
        const tokens = await exchange.json();
        let payload;
        try {
          payload = await verifyIdToken(tokens.id_token, {
            keys: app.keys, issuer: app.issuer, clientId: app.clientId, nonce: flow.nonce,
          });
        } catch (error) {
          return refuse(400, `ID token inválido: ${error.message}`);
        }
        const id = app.party.startSession({
          ...payload, accessToken: tokens.access_token, checkedAt: payload.iat * 1000,
        });
        app.sids.set(id, payload.sid);
        return outgoing.writeHead(303, { Location: `/${name}/`, "Set-Cookie": `${name}=${id}; Path=/${name}; Secure; HttpOnly; SameSite=Lax` }).end();
      }
      if (route === "session") return outgoing.writeHead(app.party.isActive(id) ? 204 : 401).end();
      outgoing.writeHead(404).end();
    } catch {
      outgoing.writeHead(500).end();
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const origin = `https://127.0.0.1:${server.address().port}`;
  return {
    ca: tls.cert,
    /**
     * `logoutPath` moves the back-channel endpoint, for a Porto whose allowlist is already fixed.
     * `requiredEntitlement` is the key the protected page needs.
     * @param {string} name
     * @param {string} [behavior]
     * @param {{ logoutPath?: string, scope?: string, requiredEntitlement?: string, freshnessMs?: number }} [options]
     */
    add(name, behavior = "ok", { logoutPath = `/${name}/backchannel-logout`, scope = "openid", requiredEntitlement, freshnessMs } = {}) {
      const app = {
        name, behavior, origin, ca: tls.cert, redirectUri: `${origin}/${name}/callback`,
        logoutUri: `${origin}${logoutPath}`, scope, requiredEntitlement, freshnessMs,
        flows: new Map(), sids: new Map(), deliveries: [], answers: [],
        /** Set once the client is registered. @type {any} */
        party: undefined,
      };
      apps.set(name, app);
      return app;
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
