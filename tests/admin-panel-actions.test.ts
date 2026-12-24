// Every panel Server Action is one of these operations, called directly here with each kind of session.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { oauthClientAccessResource } from "../src/access/schema";
import { createAccess } from "../src/access/service";
import {
  createAdminPanel, loadGroup, loadMatrix, loadMember, loadMembers, loadOverview, loadResource, type AdminServices,
} from "../src/admin/panel";
import { createHistory } from "../src/history/service";
import { createBrowserSession } from "../src/identity/browser-session";
import { createClientManagement } from "../src/identity/client-management";
import { openLocalDatabase } from "../src/identity/database";
import { oauthClient, session as sessions } from "../src/identity/federation-schema";
import { authEvents, mfaFactor, user } from "../src/identity/schema";
import { createIdentity } from "../src/identity/service";

const config = { baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900 };
const password = "test-only-account-password";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "porto-panel-"));
  const db = await openLocalDatabase(`file:${join(directory, "test.db")}`);
  t.after(async () => {
    db.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  const identity = createIdentity(db, config);
  await identity.seed(() => ({ name: "Marina", email: "owner@example.test", password }));
  const access = createAccess(db);
  const clients = createClientManagement(db, new Set(), { sessionsOf: async () => [], send: async () => {} } as never);
  const services = { identity, access, history: createHistory(db), clients } satisfies AdminServices;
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
  const panelFor = (sessionId?: string) => createAdminPanel({
    session: () => browser.adminSession(new Headers(sessionId ? { "x-test-session": sessionId } : {})),
    services,
  });

  const resource = await access.createResource(ownerId, { key: "lab", name: "Laboratório de Git", type: "application" });
  const group = await access.createMemberGroup(ownerId, { name: "Oficina" });
  return { db, services, ids, signIn, panelFor, resource, group };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function everyOperation(panel: ReturnType<typeof createAdminPanel>, f: Fixture) {
  const change = { kind: "grant" as const, resourceId: f.resource.id, userId: f.ids.ana };
  return {
    createPerson: () => panel.createPerson({ name: "Nova", email: "nova@example.test", password, group: "member" }),
    updatePerson: () => panel.updatePerson({ userId: f.ids.ana, name: "Outra", email: "ana@example.test", group: "member" }),
    removePerson: () => panel.removePerson({ userId: f.ids.ana }),
    resetSecondFactor: () => panel.resetSecondFactor({ userId: f.ids.ana }),
    previewChange: () => panel.previewChange(change),
    applyChange: () => panel.applyChange(change),
    createResource: () => panel.createResource({ name: "Novo", key: "novo", type: "application", url: "" }),
    updateResource: () => panel.updateResource({ resourceId: f.resource.id, name: "Outro", url: "" }),
    removeResource: () => panel.removeResource({ resourceId: f.resource.id }),
    createGroup: () => panel.createGroup({ name: "Novo" }),
    renameGroup: () => panel.renameGroup({ memberGroupId: f.group.id, name: "Outro" }),
    removeGroup: () => panel.removeGroup({ memberGroupId: f.group.id }),
  };
}

/** An application linked to the resource, written directly: registration needs the whole federation server. */
async function linkApplication(f: Fixture, name: string) {
  const clientId = randomUUID();
  await f.db.insert(oauthClient).values({ id: clientId, clientId, name, redirectUris: [] });
  await f.db.insert(oauthClientAccessResource).values({ clientId, resourceId: f.resource.id });
}

async function snapshot(f: Fixture) {
  const users = await f.db.select({ id: user.id, name: user.name, group: user.group }).from(user).orderBy(user.id);
  const grants = await f.services.access.listGrants(f.ids.owner, {});
  const resources = await f.services.access.listResources(f.ids.owner);
  const groups = await f.services.access.listMemberGroups(f.ids.owner);
  return { users, grants, resources, groups };
}

test("no operation runs without a current administrator session with a second factor", async (t) => {
  const f = await fixture(t);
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
  const before = await snapshot(f);
  for (const { name, sessionId, reason } of cases) {
    for (const [operation, run] of Object.entries(everyOperation(f.panelFor(sessionId), f))) {
      assert.deepEqual(await run(), { status: "denied", reason }, `${operation}, ${name}`);
    }
  }
  await f.db.delete(mfaFactor).where(eq(mfaFactor.userId, f.ids.owner));
  const withoutFactor = await f.signIn(f.ids.owner, { factor: false });
  for (const [operation, run] of Object.entries(everyOperation(f.panelFor(withoutFactor), f))) {
    assert.deepEqual(await run(), { status: "denied", reason: "mfa_setup" }, operation);
  }
  assert.deepEqual(await snapshot(f), before);
});

test("a review names who gains access and saving reports what happened", async (t) => {
  const f = await fixture(t);
  const panel = f.panelFor(await f.signIn(f.ids.owner));
  await f.services.access.addMember(f.ids.owner, f.group.id, f.ids.ana);
  await f.services.access.addMember(f.ids.owner, f.group.id, f.ids.caio);
  const change = { kind: "grant" as const, resourceId: f.resource.id, memberGroupId: f.group.id };

  const review = await panel.previewChange(change);
  assert.equal(review.status, "ok");
  if (review.status !== "ok") return;
  assert.deepEqual(review.data.impact.gained.people.map((person) => person.name), ["Ana", "Caio"]);
  assert.equal(review.data.label, "Dar acesso a 2 pessoas");
  assert.equal((await f.services.access.listGrants(f.ids.owner, {})).length, 0, "a review saves nothing");

  // The data changed after the review: the change is still saved and the actual result comes back.
  await f.services.access.removeMember(f.ids.owner, f.group.id, f.ids.caio);
  const saved = await panel.applyChange(change);
  assert.equal(saved.status, "ok");
  if (saved.status !== "ok") return;
  assert.deepEqual(saved.data.impact.gained.people.map((person) => person.name), ["Ana"]);
  assert.equal((await f.services.access.listGrants(f.ids.owner, {})).length, 1);

  assert.equal((await panel.previewChange(change)).status, "conflict");
});

test("a community_admin sees no owner data and owners count as other accounts", async (t) => {
  const f = await fixture(t);
  await f.services.access.addMember(f.ids.owner, f.group.id, f.ids.owner);
  await f.services.access.addMember(f.ids.owner, f.group.id, f.ids.ana);
  const panel = f.panelFor(await f.signIn(f.ids.admin));
  const review = await panel.previewChange({ kind: "grant", resourceId: f.resource.id, memberGroupId: f.group.id });
  assert.equal(review.status, "ok");
  if (review.status !== "ok") return;
  assert.equal(review.data.impact.otherAccounts, 1);
  assert.equal(review.data.label, "Dar acesso a Ana");

  const list = await loadMembers(f.services, f.ids.admin, {});
  const detail = await loadMember(f.services, f.ids.admin, f.ids.ana);
  const shown = JSON.stringify([list, detail, review]);
  for (const secret of ["Marina", "owner@example.test", f.ids.owner]) assert.ok(!shown.includes(secret), "owner data shown");
  assert.equal(await loadMember(f.services, f.ids.admin, f.ids.owner), null);
});

test("people are added, edited, and removed with errors next to the field", async (t) => {
  const f = await fixture(t);
  const panel = f.panelFor(await f.signIn(f.ids.owner));
  const invalid = await panel.createPerson({ name: "", email: "x", password: "short", group: "member" });
  assert.equal(invalid.status, "invalid");
  if (invalid.status === "invalid") assert.deepEqual(Object.keys(invalid.errors).sort(), ["email", "name", "password"]);
  assert.deepEqual(await panel.createPerson({ name: "Ana 2", email: "ana@example.test", password, group: "member" }),
    { status: "invalid", errors: { email: "Já existe uma conta com este e-mail." } });

  const created = await panel.createPerson({ name: "Lia", email: "lia@example.test", password, group: "member" });
  assert.equal(created.status, "ok");
  if (created.status !== "ok") return;
  const { id } = created.data;
  assert.equal((await panel.updatePerson({ userId: id, name: "Lia Reis", email: "lia@example.test", group: "community_admin" })).status, "ok");
  assert.equal((await f.services.identity.get(f.ids.owner, id)).group, "community_admin");
  assert.equal((await panel.removePerson({ userId: id })).status, "ok");
  assert.equal((await panel.removePerson({ userId: id })).status, "conflict");
  assert.equal((await panel.removePerson({ userId: f.ids.owner })).status, "failed");
});

test("a second factor reset shows in the list and follows the role rules", async (t) => {
  const f = await fixture(t);
  const factor = (userId: string) => ({ userId, id: randomUUID(), secret: "unused", lastUsedStep: 0, createdAt: new Date() });
  const admin = f.panelFor(await f.signIn(f.ids.admin));
  await f.db.insert(mfaFactor).values([factor(f.ids.ana), factor(f.ids.owner)]);
  assert.equal((await loadMember(f.services, f.ids.admin, f.ids.ana))!.person.mfaEnabled, true);
  assert.equal((await admin.resetSecondFactor({ userId: f.ids.ana })).status, "ok");
  assert.equal((await loadMember(f.services, f.ids.admin, f.ids.ana))!.person.mfaEnabled, false);
  assert.deepEqual((await loadMembers(f.services, f.ids.admin, { q: "ana@" })).rows.map((row) => row.mfaEnabled), [false]);
  assert.deepEqual(await admin.resetSecondFactor({ userId: f.ids.admin }),
    { status: "failed", message: "Você não pode redefinir o próprio segundo fator. Nada foi salvo." });
  assert.equal((await admin.resetSecondFactor({ userId: f.ids.owner })).status, "conflict");
});

test("an unexpected failure returns a request ID and does not claim the change was rejected", async (t) => {
  const f = await fixture(t);
  const session = await f.signIn(f.ids.owner);
  const broken = createAdminPanel({
    session: async () => ({ status: "ok", actorId: f.ids.owner, group: "owner", name: "M", email: "m@example.test" }),
    services: { ...f.services, identity: { ...f.services.identity, remove: async () => { throw new Error("boom"); } } },
  });
  assert.ok(session);
  const result = await broken.removePerson({ userId: f.ids.ana });
  assert.equal(result.status, "failed");
  if (result.status !== "failed") return;
  assert.match(result.requestId!, /^[0-9a-f-]{36}$/);
  assert.match(result.message, /Não foi possível confirmar/);
});

test("the member screens list groups, filters, access reasons, and recent events", async (t) => {
  const f = await fixture(t);
  const { access } = f.services;
  await access.addMember(f.ids.owner, f.group.id, f.ids.ana);
  await access.createGrant(f.ids.owner, { resourceId: f.resource.id, memberGroupId: f.group.id });
  const forum = await access.createResource(f.ids.owner, { key: "forum", name: "Fórum", type: "application" });

  const list = await loadMembers(f.services, f.ids.owner, { resourceId: f.resource.id });
  assert.deepEqual(list.rows.map((row) => [row.name, row.role, row.groups]), [["Ana", "Nenhum", ["Oficina"]]]);
  assert.equal((await loadMembers(f.services, f.ids.owner, { cursor: "not-a-cursor" })).rows.length, 4);

  const detail = (await loadMember(f.services, f.ids.owner, f.ids.ana))!;
  assert.deepEqual(detail.groups.map((group) => group.name), ["Oficina"]);
  assert.deepEqual(detail.access.map((entry) => [entry.name, entry.entitled, entry.reasons, entry.unlock]), [
    ["Fórum", false, [], "Requer uma concessão manual"],
    ["Laboratório de Git", true, ["Grupo Oficina"], null],
  ]);
  assert.match(detail.events.map((event) => event.text).join("\n"), /Marina adicionou Ana ao grupo Oficina/);

  await access.createGrant(f.ids.owner, { resourceId: forum.id, userId: f.ids.ana });
  const direct = (await loadMember(f.services, f.ids.owner, f.ids.ana))!.access[0];
  assert.deepEqual(direct.reasons, ["Concessão manual"]);
  assert.ok(direct.directGrantId);
  assert.equal(await loadMember(f.services, f.ids.owner, "missing"), null);
});

test("saving reports the committed result without running a second preview", async (t) => {
  const f = await fixture(t);
  const dryRuns: boolean[] = [];
  const spied = { ...f.services.access, createGrant: (...args: Parameters<typeof f.services.access.createGrant>) => {
    dryRuns.push(Boolean(args[2]));
    return f.services.access.createGrant(...args);
  } };
  const sessionId = await f.signIn(f.ids.owner);
  const panel = createAdminPanel({
    session: async () => ({ status: "ok", actorId: f.ids.owner, group: "owner", name: "M", email: "m@example.test" }),
    services: { ...f.services, access: spied },
  });
  assert.ok(sessionId);
  const saved = await panel.applyChange({ kind: "grant", resourceId: f.resource.id, userId: f.ids.ana });
  assert.equal(saved.status, "ok");
  if (saved.status !== "ok") return;
  assert.equal(saved.data.label, "Dar acesso a Ana");
  assert.deepEqual(dryRuns, [false]);
});

test("resources and groups are created, renamed, and deleted with errors next to the field", async (t) => {
  const f = await fixture(t);
  const panel = f.panelFor(await f.signIn(f.ids.owner));

  const invalid = await panel.createResource({ name: "", key: "A b", type: "application", url: "http://x.test" });
  assert.equal(invalid.status, "invalid");
  if (invalid.status === "invalid") assert.deepEqual(Object.keys(invalid.errors).sort(), ["key", "name", "url"]);
  assert.deepEqual(await panel.createResource({ name: "Outro", key: "lab", type: "application", url: "" }),
    { status: "invalid", errors: { key: "Já existe um recurso com este identificador." } });
  // No MCP server is configured here.
  assert.deepEqual(await panel.createResource({ name: "API", key: "api", type: "api", url: "" }),
    { status: "invalid", errors: { type: "Um recurso do tipo API exige um servidor MCP configurado pelo operador." } });

  const created = await panel.createResource({ name: "Fórum", key: "forum", type: "application", url: "https://forum.example.test" });
  assert.equal(created.status, "ok");
  if (created.status !== "ok") return;
  const resourceId = created.data.id;
  assert.equal((await panel.updateResource({ resourceId, name: "Fórum novo", url: "" })).status, "ok");
  const edited = (await loadResource(f.services, f.ids.owner, resourceId))!;
  assert.deepEqual([edited.name, edited.url, edited.key], ["Fórum novo", null, "forum"]);
  assert.equal((await panel.removeResource({ resourceId })).status, "ok");
  assert.equal((await panel.removeResource({ resourceId })).status, "conflict");
  assert.equal(await loadResource(f.services, f.ids.owner, resourceId), null);

  assert.deepEqual(await panel.createGroup({ name: "Oficina" }),
    { status: "invalid", errors: { name: "Já existe um grupo com este nome." } });
  const group = await panel.createGroup({ name: "Fórum" });
  assert.equal(group.status, "ok");
  if (group.status !== "ok") return;
  const memberGroupId = group.data.id;
  assert.equal((await panel.renameGroup({ memberGroupId, name: "Turma" })).status, "ok");
  assert.equal((await loadGroup(f.services, f.ids.owner, memberGroupId))!.name, "Turma");
  assert.equal((await panel.removeGroup({ memberGroupId })).status, "ok");
  assert.equal(await loadGroup(f.services, f.ids.owner, memberGroupId), null);
});

test("an API resource uses the configured MCP server", async (t) => {
  const f = await fixture(t);
  const mcpResource = "https://mcp.example.test/mcp";
  const services = { ...f.services, access: createAccess(f.db, { mcpResource }) };
  const panel = createAdminPanel({
    session: async () => ({ status: "ok", actorId: f.ids.owner, group: "owner", name: "M", email: "m@example.test" }),
    services,
  });
  assert.equal((await panel.createResource({ name: "MCP", key: "mcp", type: "api", url: "" })).status, "ok");
  assert.equal((await loadMatrix(services, f.ids.owner)).resources.find((entry) => entry.name === "MCP")!.destination, mcpResource);
  assert.deepEqual(await panel.createResource({ name: "MCP 2", key: "mcp2", type: "api", url: "" }),
    { status: "invalid", errors: { type: "Já existe um recurso para o servidor MCP configurado." } });
});

test("a deletion that is refused lists what has to be removed first", async (t) => {
  const f = await fixture(t);
  const { access } = f.services;
  const panel = f.panelFor(await f.signIn(f.ids.owner));
  await access.addMember(f.ids.owner, f.group.id, f.ids.ana);
  await access.createGrant(f.ids.owner, { resourceId: f.resource.id, memberGroupId: f.group.id });
  await access.createGrant(f.ids.owner, { resourceId: f.resource.id, userId: f.ids.caio });
  await linkApplication(f, "Cursos");

  const resource = await panel.removeResource({ resourceId: f.resource.id });
  assert.equal(resource.status, "blocked");
  if (resource.status !== "blocked") return;
  assert.deepEqual(resource.blockers, [
    { label: "O grupo Oficina inclui este recurso", href: "/admin/access" },
    { label: "Concessão manual para Caio", href: `/admin/members/${f.ids.caio}` },
    { label: "O aplicativo Cursos está ligado a este recurso", href: "/admin/apps" },
  ]);
  const group = await panel.removeGroup({ memberGroupId: f.group.id });
  assert.equal(group.status, "blocked");
  if (group.status !== "blocked") return;
  assert.deepEqual(group.blockers, [
    { label: "Ana participa do grupo", href: `/admin/members/${f.ids.ana}` },
    { label: "O grupo inclui o recurso Laboratório de Git", href: "/admin/access" },
  ]);

  // An owner is only counted for a community_admin.
  await access.addMember(f.ids.owner, f.group.id, f.ids.owner);
  await access.createGrant(f.ids.owner, { resourceId: f.resource.id, userId: f.ids.owner });
  const admin = f.panelFor(await f.signIn(f.ids.admin));
  for (const result of [await admin.removeGroup({ memberGroupId: f.group.id }), await admin.removeResource({ resourceId: f.resource.id })]) {
    assert.equal(result.status, "blocked");
    assert.ok(!JSON.stringify(result).includes("Marina"));
    assert.ok(JSON.stringify(result).includes("1 conta que você não pode ver"));
  }
});

test("the matrix says which groups include each resource and counts manual grants", async (t) => {
  const f = await fixture(t);
  const { access } = f.services;
  const forum = await access.createResource(f.ids.owner, { key: "forum", name: "Fórum", type: "application", url: "https://forum.example.test/" });
  const grant = (await access.createGrant(f.ids.owner, { resourceId: forum.id, memberGroupId: f.group.id })).value!;
  await access.createGrant(f.ids.owner, { resourceId: forum.id, userId: f.ids.ana });
  await access.createGrant(f.ids.owner, { resourceId: forum.id, userId: f.ids.owner });

  const matrix = await loadMatrix(f.services, f.ids.owner);
  assert.deepEqual(matrix.groups, [{ id: f.group.id, name: "Oficina" }]);
  assert.deepEqual(matrix.resources.map((entry) => [entry.name, entry.destination, entry.manualGrants, entry.grants]), [
    ["Fórum", "https://forum.example.test/", 2, { [f.group.id]: grant.id }],
    ["Laboratório de Git", null, 0, {}],
  ]);
  assert.equal((await loadMatrix(f.services, f.ids.admin)).resources[0].manualGrants, 1);

  const manual = await loadMembers(f.services, f.ids.admin, { directResourceId: forum.id });
  assert.deepEqual(manual.rows.map((row) => row.name), ["Ana"]);
  const without = await loadMembers(f.services, f.ids.owner, { access: "none" });
  assert.deepEqual(without.rows.map((row) => row.name).sort(), ["Caio", "Rafa"]);
});

test("the overview shows the steps left, and then only what needs attention", async (t) => {
  const f = await fixture(t);
  const { access } = f.services;
  const now = new Date("2026-03-10T12:00:00.000Z");
  const overview = (actorId = f.ids.owner) => loadOverview(f.services, actorId, now);
  const done = async () => (await overview()).steps.map((step) => [step.id, step.done]);

  assert.deepEqual(await done(), [["resource", true], ["app", false], ["member", true], ["access", false]]);
  assert.equal((await overview()).withoutAccess, 0, "not shown while the installation is being set up");
  assert.equal((await overview()).failedSignOuts, null);
  // Including a resource in a group with nobody in it gives no access yet.
  await access.createGrant(f.ids.owner, { resourceId: f.resource.id, memberGroupId: f.group.id });
  assert.deepEqual((await done()).at(-1), ["access", false]);

  await linkApplication(f, "Cursos");
  await access.createGrant(f.ids.owner, { resourceId: f.resource.id, userId: f.ids.ana });
  const failure = (id: string, daysAgo: number, outcome: "success" | "failure" = "failure") => ({
    id, type: "client_sign_out" as const, source: "sso" as const, outcome,
    occurredAt: new Date(now.getTime() - daysAgo * 86_400_000),
  });
  await f.db.insert(authEvents).values([failure("a", 1), failure("b", 6), failure("c", 8), failure("d", 1, "success")] as never);

  const ready = await overview();
  assert.ok(ready.steps.every((step) => step.done));
  assert.equal(ready.withoutAccess, 3);
  assert.deepEqual(ready.failedSignOuts, {
    count: 2, more: false,
    href: "/admin/history?type=client_sign_out&outcome=failure&from=2026-03-03T12%3A00%3A00.000Z",
  });
  assert.equal((await overview(f.ids.admin)).withoutAccess, 2);
});
