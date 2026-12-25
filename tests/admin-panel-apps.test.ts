// The Aplicativos and Histórico screens' use of the domain (Spec 008), without HTTP or a browser.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { decodeJwt } from "jose";
import { createAccess } from "../src/access/service";
import { createAdminApps, loadApp, loadApps, type AppServices, shownLogoutUrls } from "../src/admin/apps";
import { receivedClaims, receivedSentence } from "../src/admin/apps-claims";
import { findPeople, historyHref, loadHistory, parseHistoryFilters } from "../src/admin/history";
import { createHistory } from "../src/history/service";
import { createBrowserSession } from "../src/identity/browser-session";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation } from "../src/identity/federation";
import { session as sessions } from "../src/identity/federation-schema";
import { authEvents, mfaFactor, user } from "../src/identity/schema";
import { createIdentity } from "../src/identity/service";
import { withSecondFactor } from "./mfa-support";

const logoutUrl = "https://forum.example.test/logout";
const otherLogoutUrl = "https://course.example.test/logout";
const mcpResource = "http://localhost:3333/mcp";
const config = { baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900 };
const password = "test-only-account-password";
const callback = "https://forum.example.test/callback";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "porto-apps-"));
  const db = await openLocalDatabase(`file:${join(directory, "test.db")}`);
  t.after(async () => {
    db.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const federation = createFederation(db, { ...config, logoutUrls: [logoutUrl, otherLogoutUrl], mcp: { resource: mcpResource } },
    (async () => new Response(null, { status: 204 })) as typeof fetch);
  const identity = createIdentity(db, config);
  await identity.seed(() => ({ name: "Marina", email: "owner@example.test", password }));
  const access = createAccess(db);
  const services: AppServices = {
    identity, access, history: createHistory(db), clients: { ...federation.clients, register: federation.register },
  };
  const ownerId = (await db.select({ id: user.id }).from(user).get())!.id;
  const create = async (name: string, group: "community_admin" | "member") =>
    (await identity.create(ownerId, { name, group, email: `${name.toLowerCase()}@example.test`, password })).id;
  const ids = {
    owner: ownerId, admin: await create("Rafa", "community_admin"),
    ana: await create("Ana", "member"), caio: await create("Caio", "member"),
  };

  // The cookie reader is replaced by a header naming the session; every other check is the real one.
  const browser = createBrowserSession(db, async (headers) => {
    const id = headers.get("x-test-session");
    return id ? { session: { id } } : null;
  });
  async function signIn(userId: string, options: { age?: number; mfa?: boolean; factor?: boolean } = {}) {
    const { age = 0, mfa = true, factor = true } = options;
    const id = randomUUID();
    const created = new Date(Date.now() - age);
    await db.insert(sessions).values({
      id, token: randomUUID(), userId, createdAt: created, updatedAt: created,
      expiresAt: new Date(Date.now() + 86_400_000), mfaVerifiedAt: mfa ? created : null,
    });
    if (factor) {
      await db.insert(mfaFactor).values({ userId, id: randomUUID(), secret: "unused", lastUsedStep: 0, createdAt: created })
        .onConflictDoNothing();
    }
    return id;
  }
  const panelFor = (sessionId?: string) => createAdminApps({
    session: () => browser.adminSession(new Headers(sessionId ? { "x-test-session": sessionId } : {})),
    services, logoutUrls: [logoutUrl, otherLogoutUrl], mcpResource,
  });

  const lab = await access.createResource(ownerId, { key: "lab", name: "Laboratório de Git", type: "application" });
  const forum = await access.createResource(ownerId, { key: "forum", name: "Fórum", type: "application" });
  const group = await access.createMemberGroup(ownerId, { name: "Oficina" });
  return { db, federation, services, ids, signIn, panelFor, lab, forum, group };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const form = (overrides: Record<string, unknown> = {}) => ({
  kind: "web", name: "Fórum Discourse", redirectUris: `${callback}\n`, postLogoutRedirectUris: "",
  backchannelLogoutUri: logoutUrl, allowedScopes: ["profile"], accessResourceIds: [] as string[], ...overrides,
});

async function register(f: Fixture, overrides: Record<string, unknown> = {}) {
  const result = await f.panelFor(await f.signIn(f.ids.owner)).register(form(overrides));
  assert.equal(result.status, "ok", JSON.stringify(result));
  return result.status === "ok" ? result.data : undefined!;
}

const read = async (f: Fixture, id: string) => (await loadApp(f.services, f.ids.owner, id))!;

const editForm = async (f: Fixture, id: string, overrides: Record<string, unknown> = {}) => {
  const app = await read(f, id);
  return {
    clientId: id, updatedAt: app.updatedAt, name: app.name, redirectUris: app.redirectUris.join("\n"),
    postLogoutRedirectUris: app.postLogoutRedirectUris.join("\n"), backchannelLogoutUri: app.backchannelLogoutUri,
    allowedScopes: app.scopes, accessResourceIds: app.resources.map((resource) => resource.id), ...overrides,
  };
};

test("no application operation runs without a current administrator session with a second factor", async (t) => {
  const f = await fixture(t);
  const { id } = await register(f);
  const demoted = await f.signIn(f.ids.admin);
  await f.services.identity.edit(f.ids.owner, f.ids.admin, { group: "member" });
  const cases = [
    { name: "signed out", sessionId: undefined, reason: "signed_out" },
    { name: "unknown session", sessionId: randomUUID(), reason: "signed_out" },
    { name: "member", sessionId: await f.signIn(f.ids.caio), reason: "forbidden" },
    { name: "demoted administrator", sessionId: demoted, reason: "forbidden" },
    { name: "older than 12 hours", sessionId: await f.signIn(f.ids.owner, { age: 13 * 3_600_000 }), reason: "expired" },
    { name: "second factor not completed", sessionId: await f.signIn(f.ids.owner, { mfa: false }), reason: "mfa_required" },
  ];
  const change = await editForm(f, id, { name: "Outro" });
  const operations = (panel: ReturnType<typeof createAdminApps>) => ({
    register: () => panel.register(form({ name: "Intruso" })),
    edit: () => panel.edit(change),
    previewUnlink: () => panel.previewUnlink({ clientId: id, accessResourceIds: [] }),
    setEnabled: () => panel.setEnabled({ clientId: id, enabled: false }),
    replaceSecret: () => panel.replaceSecret({ clientId: id }),
    remove: () => panel.remove({ clientId: id, confirmation: "Fórum Discourse" }),
  });
  const snapshot = async () => ({
    apps: await f.db.$client.execute("select * from oauth_client"),
    events: (await f.db.select().from(authEvents)).length,
  });
  // Signing in records events, so every session exists before the snapshot.
  const withoutFactor = await f.signIn(f.ids.owner, { factor: false });
  const before = JSON.stringify(await snapshot());
  for (const { name, sessionId, reason } of cases) {
    for (const [operation, run] of Object.entries(operations(f.panelFor(sessionId)))) {
      assert.deepEqual(await run(), { status: "denied", reason }, `${operation}, ${name}`);
    }
  }
  await f.db.delete(mfaFactor).where(eq(mfaFactor.userId, f.ids.owner));
  for (const [operation, run] of Object.entries(operations(f.panelFor(withoutFactor)))) {
    assert.deepEqual(await run(), { status: "denied", reason: "mfa_setup" }, operation);
  }
  assert.equal(JSON.stringify(await snapshot()), before);
});

test("registration returns the secret once and puts each problem next to its field", async (t) => {
  const f = await fixture(t);
  const panel = f.panelFor(await f.signIn(f.ids.owner));
  const invalid = await panel.register(form({
    name: " ", redirectUris: "not a url", postLogoutRedirectUris: `${callback}\nhttp://example.test/`,
    backchannelLogoutUri: "nada",
  }));
  assert.equal(invalid.status, "invalid");
  if (invalid.status !== "invalid") return;
  assert.deepEqual(Object.keys(invalid.errors).sort(),
    ["backchannelLogoutUri", "name", "postLogoutRedirectUris", "redirectUris"]);
  assert.match(invalid.errors.redirectUris, /linha 1/i);
  assert.match(invalid.errors.postLogoutRedirectUris, /linha 2/i);

  const empty = await panel.register(form({ redirectUris: "  \n " }));
  assert.deepEqual(empty, { status: "invalid", errors: { redirectUris: "Informe pelo menos um endereço de retorno." } });
  assert.deepEqual(await panel.register(form({ backchannelLogoutUri: "https://evil.example.test/logout" })), {
    status: "invalid",
    errors: { backchannelLogoutUri: "Este endereço não foi permitido por quem opera a instalação." },
  });
  const unscoped = await panel.register(form({ accessResourceIds: [f.lab.id] }));
  assert.equal(unscoped.status === "invalid" && Boolean(unscoped.errors.accessResourceIds), true);
  assert.equal((await panel.register(form({ allowedScopes: ["entitlements"], accessResourceIds: ["gone"] }))).status, "conflict");
  assert.equal((await loadApps(f.services, f.ids.owner)).rows.length, 0, "nothing was saved");

  const created = await panel.register(form({ allowedScopes: ["profile", "entitlements"], accessResourceIds: [f.lab.id] }));
  assert.equal(created.status, "ok");
  if (created.status !== "ok") return;
  assert.match(created.data.secret, /^[\w-]{43}$/);
  const app = await read(f, created.data.id);
  assert.deepEqual([app.name, app.enabled, app.mcpResource, app.scopes, app.resources],
    ["Fórum Discourse", true, null, ["openid", "profile", "entitlements"], [{ id: f.lab.id, name: "Laboratório de Git" }]]);
  const shown = JSON.stringify([app, await loadApps(f.services, f.ids.owner)]);
  assert.ok(!shown.includes(created.data.secret));
  assert.ok(!shown.includes(createHash("sha256").update(created.data.secret).digest("base64url")), "no hash leaves");
});

test("an MCP application keeps its fixed scope and resource", async (t) => {
  const f = await fixture(t);
  const { id } = await register(f, { kind: "mcp", name: "Servidor MCP", allowedScopes: ["email"], accessResourceIds: [f.lab.id] });
  const app = await read(f, id);
  assert.deepEqual([app.mcpResource, app.scopes, app.resources], [mcpResource, ["mcp:tools"], []]);
  const panel = f.panelFor(await f.signIn(f.ids.owner));
  assert.equal((await panel.edit(await editForm(f, id, { name: "MCP", allowedScopes: ["openid", "email"] }))).status, "ok");
  assert.deepEqual((await read(f, id)).scopes, ["mcp:tools"]);

  const withoutMcp = createAdminApps({
    session: async () => ({ status: "ok", actorId: f.ids.owner, group: "owner", name: "M", email: "m@example.test" }),
    services: f.services, logoutUrls: [logoutUrl],
  });
  assert.equal((await withoutMcp.register(form({ kind: "mcp" }))).status, "invalid");
});

test("an edit sends only what changed and refuses to overwrite a newer change", async (t) => {
  const f = await fixture(t);
  const { id } = await register(f);
  const panel = f.panelFor(await f.signIn(f.ids.owner));
  const stale = await editForm(f, id, { name: "Nome antigo" });
  const events = async () => (await f.db.select().from(authEvents).where(eq(authEvents.type, "client_updated"))).length;

  assert.equal((await panel.edit(await editForm(f, id))).status, "ok");
  assert.equal(await events(), 0);
  await new Promise((done) => setTimeout(done, 5));
  assert.equal((await panel.edit(await editForm(f, id, { name: "Fórum", redirectUris: `${callback}\n${callback}/2` }))).status, "ok");
  assert.deepEqual((await read(f, id)).redirectUris, [callback, `${callback}/2`]);
  const conflict = await panel.edit(stale);
  assert.equal(conflict.status, "conflict");
  assert.equal((await read(f, id)).name, "Fórum");

  const refused = await panel.edit(await editForm(f, id, { backchannelLogoutUri: "https://evil.example.test/out" }));
  assert.equal(refused.status === "invalid" && Boolean(refused.errors.backchannelLogoutUri), true);
  // An address the operator has since removed does not block other edits.
  const narrowed = createAdminApps({
    session: async () => ({ status: "ok", actorId: f.ids.owner, group: "owner", name: "M", email: "m@example.test" }),
    services: f.services, logoutUrls: [otherLogoutUrl],
  });
  assert.equal((await narrowed.edit(await editForm(f, id, { name: "Fórum novo" }))).status, "ok");
});

test("unlinking a resource names who stops receiving it, without owner data for a community_admin", async (t) => {
  const f = await fixture(t);
  const { access } = f.services;
  await access.addMember(f.ids.owner, f.group.id, f.ids.ana);
  await access.addMember(f.ids.owner, f.group.id, f.ids.owner);
  await access.createGrant(f.ids.owner, { resourceId: f.lab.id, memberGroupId: f.group.id });
  await access.createGrant(f.ids.owner, { resourceId: f.lab.id, userId: f.ids.ana });
  await access.createGrant(f.ids.owner, { resourceId: f.forum.id, userId: f.ids.caio });
  const { id } = await register(f, { allowedScopes: ["entitlements"], accessResourceIds: [f.lab.id, f.forum.id] });

  const owner = await f.panelFor(await f.signIn(f.ids.owner)).previewUnlink({ clientId: id, accessResourceIds: [] });
  assert.deepEqual(owner, { status: "ok", data: {
    count: 3, ownersHidden: false, people: [
      { id: f.ids.ana, name: "Ana", resources: ["Laboratório de Git"] },
      { id: f.ids.caio, name: "Caio", resources: ["Fórum"] },
      { id: f.ids.owner, name: "Marina", resources: ["Laboratório de Git"] },
    ],
  } });
  const admin = await f.panelFor(await f.signIn(f.ids.admin)).previewUnlink({ clientId: id, accessResourceIds: [f.forum.id] });
  assert.equal(admin.status, "ok");
  if (admin.status !== "ok") return;
  assert.deepEqual(admin.data.people.map((person) => person.name), ["Ana"]);
  assert.equal(admin.data.ownersHidden, true);
  assert.ok(!JSON.stringify(admin).includes("Marina") && !JSON.stringify(admin).includes(f.ids.owner));
  assert.equal((await read(f, id)).resources.length, 2, "a preview saves nothing");
});

test("disabling, enabling, replacing the secret, and deleting with the name", async (t) => {
  const f = await fixture(t);
  const { id, secret } = await register(f);
  const panel = f.panelFor(await f.signIn(f.ids.owner));
  assert.equal((await panel.setEnabled({ clientId: id, enabled: false })).status, "ok");
  assert.equal((await read(f, id)).enabled, false);
  assert.equal((await panel.setEnabled({ clientId: id, enabled: true })).status, "ok");
  const replaced = await panel.replaceSecret({ clientId: id });
  assert.equal(replaced.status, "ok");
  assert.notEqual(replaced.status === "ok" && replaced.data.secret, secret);
  assert.deepEqual(await panel.remove({ clientId: id, confirmation: "fórum" }),
    { status: "invalid", errors: { confirmation: "Digite o nome exatamente como aparece acima." } });
  assert.equal((await panel.remove({ clientId: id, confirmation: "Fórum Discourse" })).status, "ok");
  assert.equal(await loadApp(f.services, f.ids.owner, id), null);
  assert.equal((await panel.replaceSecret({ clientId: id })).status, "conflict");
  assert.equal((await panel.setEnabled({ clientId: id, enabled: true })).status, "conflict");
});

test("an unexpected failure returns a request ID", async (t) => {
  const f = await fixture(t);
  const broken = createAdminApps({
    session: async () => ({ status: "ok", actorId: f.ids.owner, group: "owner", name: "M", email: "m@example.test" }),
    services: { ...f.services, clients: { ...f.services.clients, replaceSecret: async () => { throw new Error("boom"); } } },
    logoutUrls: [],
  });
  const result = await broken.replaceSecret({ clientId: "any" });
  assert.equal(result.status, "failed");
  if (result.status !== "failed") return;
  assert.match(result.requestId!, /^[0-9a-f-]{36}$/);
  assert.match(result.message, /Não foi possível confirmar/);
});

/** A real code exchange through the provider, with every scope the client may request. */
async function claimsReceived(f: Fixture, client: { id: string; secret: string }, email: string, scope: string) {
  const verifier = "v".repeat(43);
  const url = new URL(`${config.baseURL}/oauth/authorize`);
  url.search = new URLSearchParams({
    client_id: client.id, redirect_uri: callback, response_type: "code", scope, state: "s", nonce: "n",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  }).toString();
  let response = await f.federation.handle(new Request(url, { headers: { accept: "text/html" } }));
  let location = new URL(response.headers.get("location")!, config.baseURL);
  response = (await f.federation.signIn(new Request(location, { method: "POST", headers: { origin: config.baseURL } }),
    { email, password, oauth_query: location.search.slice(1) }))!;
  response = await withSecondFactor(f.db, config, f.federation, email, response);
  location = new URL(response.headers.get("location")!, config.baseURL);
  const exchanged = await f.federation.handle(new Request(`${config.baseURL}/oauth/token`, {
    method: "POST", headers: { authorization: `Basic ${Buffer.from(`${client.id}:${client.secret}`).toString("base64")}` },
    body: new URLSearchParams({
      grant_type: "authorization_code", code: location.searchParams.get("code")!, code_verifier: verifier, redirect_uri: callback,
    }),
  }));
  assert.equal(exchanged.status, 200);
  const { id_token, access_token } = await exchanged.json() as { id_token: string; access_token: string };
  const userinfo = await (await f.federation.handle(new Request(`${config.baseURL}/oauth/userinfo`, {
    headers: { authorization: `Bearer ${access_token}` },
  }))).json() as Record<string, unknown>;
  return { idToken: decodeJwt(id_token), userinfo };
}

test("the screen lists exactly the claims the application receives", async (t) => {
  const f = await fixture(t);
  const created = await register(f, { allowedScopes: ["profile", "email", "entitlements"], accessResourceIds: [f.lab.id] });
  const app = await read(f, created.id);
  const listed = receivedClaims(app.scopes, app.resources.map((resource) => resource.name)).flatMap((entry) => entry.claims);
  await f.services.identity.create(f.ids.owner, { name: "Ana Lima", group: "member", email: "ana.lima@example.test", password });
  const { idToken, userinfo } = await claimsReceived(f, created, "ana.lima@example.test", "openid profile email entitlements");
  // Protocol bookkeeping, which the screen mentions as such.
  const protocol = ["iss", "aud", "exp", "iat", "nonce", "auth_time", "acr", "at_hash"];
  const received = new Set([...Object.keys(idToken), ...Object.keys(userinfo)].filter((claim) => !protocol.includes(claim)));
  assert.deepEqual([...received].sort(), [...listed].sort());

  assert.equal(receivedSentence(["openid", "profile", "entitlements"], ["Laboratório de Git"]),
    "Este aplicativo recebe: identificador da conta, identificador da sessão, nome e acesso a Laboratório de Git.");
  assert.equal(receivedSentence(["openid"], []),
    "Este aplicativo recebe: identificador da conta e identificador da sessão.");
});

test("only allowed sign-out addresses without credentials or query strings are shown", () => {
  assert.deepEqual(shownLogoutUrls([logoutUrl]), { urls: [logoutUrl], omitted: false });
  assert.deepEqual(shownLogoutUrls([logoutUrl, "https://a.example.test/out?key=x", "https://u:p@a.example.test/", "junk"]),
    { urls: [logoutUrl], omitted: true });
});

test("history filters live in the URL, and unusable ones are dropped or explained", () => {
  const from = "2026-12-01T00:00:00.000Z";
  assert.deepEqual(parseHistoryFilters({
    type: "client_sign_out", outcome: "failure", from, category: "access", userId: ["a", "b"], limit: "2", bogus: "1",
    clientId: "c1", to: "yesterday",
  }), { filters: { type: "client_sign_out", outcome: "failure", from, clientId: "c1" }, errors: {} });
  assert.equal(historyHref({}), "/admin/history");
  assert.equal(historyHref({ outcome: "failure" }), "/admin/history?outcome=failure");
  const reversed = parseHistoryFilters({ from, to: "2026-11-01T00:00:00Z" });
  assert.match(reversed.errors.to!, /depois/);
});

test("the history shows events in words, pages by cursor, and names deleted accounts and applications", async (t) => {
  const f = await fixture(t);
  const { id } = await register(f);
  const { access, identity } = f.services;
  await access.createGrant(f.ids.owner, { resourceId: f.lab.id, userId: f.ids.caio });
  await identity.remove(f.ids.owner, f.ids.caio);
  await f.services.clients.remove(f.ids.owner, id);

  const all = await loadHistory(f.services, f.ids.owner, {});
  assert.equal(all.restarted, false);
  const grant = all.rows.find((row) => row.type === "access_granted")!;
  assert.deepEqual([grant.text, grant.person, grant.application, grant.outcome],
    ["Marina deu acesso manual a Laboratório de Git para Conta excluída", { id: f.ids.caio, name: "Conta excluída" }, null, "success"]);
  const registered = all.rows.find((row) => row.type === "client_registered")!;
  assert.deepEqual(registered.application, { id, name: "Aplicativo excluído" });

  assert.deepEqual((await loadHistory(f.services, f.ids.owner, { category: "access" })).rows.map((row) => row.type), ["access_granted"]);
  const restarted = await loadHistory(f.services, f.ids.owner, { cursor: "nonsense" });
  assert.equal(restarted.restarted, true);
  assert.deepEqual(restarted.rows, all.rows);

  const now = Date.now();
  await f.db.insert(authEvents).values(Array.from({ length: 60 }, (_, index) => ({
    id: randomUUID(), occurredAt: new Date(now - index * 1000), type: "porto_sign_out" as const, source: "sso" as const,
    outcome: "success" as const, accountId: f.ids.ana,
  })));
  const first = await loadHistory(f.services, f.ids.owner, { type: "porto_sign_out" });
  assert.equal(first.rows.length, 50);
  const second = await loadHistory(f.services, f.ids.owner, { type: "porto_sign_out", cursor: first.nextCursor! });
  assert.equal(second.rows.length, 10);
  assert.equal(second.nextCursor, null);

  // A community_admin neither sees the owner nor learns a name by filtering on the owner's ID.
  const admin = await loadHistory(f.services, f.ids.admin, {});
  assert.ok(!JSON.stringify(admin).includes("Marina") && !JSON.stringify(admin).includes(f.ids.owner));
  const filtered = await loadHistory(f.services, f.ids.admin, { userId: f.ids.owner });
  assert.deepEqual([filtered.rows, filtered.personName], [[], null]);
  assert.equal((await loadHistory(f.services, f.ids.owner, { userId: f.ids.ana })).personName, "Ana");
  assert.deepEqual((await findPeople(f.services, f.ids.owner, "ana@")).map((person) => person.name), ["Ana"]);
  assert.deepEqual(await findPeople(f.services, f.ids.admin, "owner@"), []);
});

test("an application shows its last successful sign-in, or none", async (t) => {
  const f = await fixture(t);
  const { id } = await register(f);
  const other = await register(f, { name: "Curso" });
  const at = new Date("2026-12-20T10:00:00.000Z");
  await f.db.insert(authEvents).values([
    { id: randomUUID(), occurredAt: at, type: "federated_sign_in", source: "sso", outcome: "success", accountId: f.ids.ana, clientId: id },
    { id: randomUUID(), occurredAt: new Date(), type: "federated_sign_in", source: "sso", outcome: "failure", accountId: f.ids.ana, clientId: id },
  ]);
  const list = await loadApps(f.services, f.ids.owner);
  assert.deepEqual(list.rows.map((row) => [row.id, row.name, row.enabled, row.resources, row.lastSignIn]),
    [[other.id, "Curso", true, [], null], [id, "Fórum Discourse", true, [], at.toISOString()]]);
  assert.equal((await loadApps(f.services, f.ids.owner, "junk")).rows.length, 2);
});
