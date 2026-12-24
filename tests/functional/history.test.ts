// Spec 007, acceptance criteria 1-5, over HTTP. Purge (criterion 6) is a script, covered in tests/history.test.ts.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import {
  api, browser, communityAdmin, createGrant, createResource, createUser, deleteGrant, entitlementClient,
  expectStatus, memberToken, origin, ownerCredentials, ownerId, ownerToken, signInTo, unique,
  type Browser,
} from "./support";

const path = "/api/admin/auth-events";

type Item = {
  id: string; occurredAt: string; category: string; type: string; source: string; outcome: string;
  account: { id: string; name: string | null } | null; actor: { id: string; name: string | null } | null;
  client: { id: string; name: string | null } | null; target: { type: string; id: string; name: string | null } | null;
  details: Record<string, string>;
};

async function page(query: Record<string, string>, token?: string) {
  const reply = await api("GET", `${path}?${new URLSearchParams(query)}`, { token: token ?? await ownerToken() });
  return expectStatus(reply, 200, undefined, "list events") as { events: Item[]; nextCursor: string | null };
}

async function all(query: Record<string, string>, token?: string) {
  const events: Item[] = [];
  let cursor: string | null = null;
  do {
    const next: Awaited<ReturnType<typeof page>> = await page({ limit: "100", ...query, ...(cursor ? { cursor } : {}) }, token);
    events.push(...next.events);
    cursor = next.nextCursor;
  } while (cursor);
  return events;
}

// Some events are recorded to the second, so steps that must stay in order are kept apart.
const nextSecond = () => sleep(1100);

test("an owner finds a sign-in, a failed password, a federated sign-in, and a sign-out by account, in order", async () => {
  const account = await createUser();
  const resource = await createResource();
  const client = await entitlementClient([resource.id]);
  await assert.rejects(browser({ ...account, password: "not-the-password" }).authorize(client));
  await nextSecond();
  const session = browser(account);
  await session.authorize(client);
  await nextSecond();
  const signedIn = await signInTo(session, client);
  await nextSecond();
  assert.equal((await session.send("/oauth/sign-out", { method: "POST", headers: { origin } })).status, 200);

  const events = await all({ userId: account.id });
  const oldestFirst = [...events].reverse().map((event) => `${event.type}:${event.outcome}`);
  assert.deepEqual(oldestFirst.slice(0, 3),
    ["porto_sign_in:failure", "porto_sign_in:success", "federated_sign_in:success"]);
  // The notice to the client and the end of the Porto session happen together.
  assert.deepEqual(oldestFirst.slice(3).map((item) => item.split(":")[0]).sort(), ["client_sign_out", "porto_sign_out"]);
  assert.deepEqual(events.map((event) => event.occurredAt), events.map((event) => event.occurredAt).sort().reverse());
  for (const event of events) {
    assert.equal(event.category, "authentication");
    assert.deepEqual(event.account, { id: account.id, name: account.name });
  }
  assert.equal(events.find((event) => event.type === "federated_sign_in")!.client!.id, client.id);
  assert.deepEqual((await all({ clientId: client.id, type: "federated_sign_in" })).map((event) => event.account!.id), [account.id]);

  // Criterion 5, with the values this journey created. Session IDs travel in ID tokens, never in the history.
  const sid = signedIn.claims.sid as string;
  assert.ok(sid);
  const unknown = `unknown-${unique()}@example.test`;
  expectStatus(await api("POST", "/api/admin/auth/login", { body: { email: unknown, password: "not-the-password" } }), 401);
  await assert.rejects(browser({ email: unknown, password: "not-the-password" }).authorize(client));
  const history = JSON.stringify(await all({}));
  const secrets = [sid, unknown, account.password, account.email, "not-the-password", client.secret,
    signedIn.accessToken, await ownerToken(), ownerCredentials().password, ownerCredentials().email, "logout:"];
  for (const [index, secret] of secrets.entries()) assert.ok(!history.includes(secret), `secret ${index} in the history`);
  let cursor = (await page({ userId: account.id, limit: "1" })).nextCursor;
  while (cursor) {
    assert.ok(!Buffer.from(cursor, "base64url").toString().includes(sid), "session ID in a cursor");
    cursor = (await page({ userId: account.id, limit: "1", cursor })).nextCursor;
  }
});

test("an access change shows who made it, for whom, and for which resource", async () => {
  const actor = await communityAdmin();
  const account = await createUser();
  const resource = await createResource();
  const grant = expectStatus(await api("POST", "/api/admin/grants", {
    token: actor.token, body: { resourceId: resource.id, userId: account.id },
  }), 201).grant;
  const events = await all({ userId: account.id, category: "access" }, actor.token);
  assert.equal(events.length, 1);
  const [{ id, occurredAt, ...event }] = events;
  assert.ok(id && Date.parse(occurredAt));
  assert.deepEqual(event, {
    category: "access", type: "access_granted", source: "admin_api", outcome: "success",
    account: { id: account.id, name: account.name }, actor: { id: actor.id, name: actor.name }, client: null,
    target: { type: "resource", id: resource.id, name: resource.name },
    details: { grantId: grant.id, resourceId: resource.id },
  });
});

test("a client change shows who made it and which fields changed", async () => {
  const client = await entitlementClient([]);
  expectStatus(await api("PATCH", `/api/admin/oidc/clients/${client.id}`, { token: await ownerToken(), body: { name: "Renamed" } }), 200);
  const [event] = await all({ clientId: client.id, type: "client_updated" });
  assert.deepEqual([event.category, event.actor!.id, event.target, event.details], [
    "client", await ownerId(), { type: "client", id: client.id, name: "Renamed" }, { changedFields: "name" },
  ]);
});

test("paging returns each event once, with equal timestamps and events added while paging", async () => {
  const account = await createUser();
  const resource = await createResource();
  const client = await entitlementClient([resource.id]);
  const sessions: Browser[] = [];
  for (let index = 0; index < 6; index++) {
    const session = browser(account);
    await session.authorize(client);
    sessions.push(session);
  }
  const signOut = async (session: Browser) =>
    assert.equal((await session.send("/oauth/sign-out", { method: "POST", headers: { origin } })).status, 200);
  // Porto records sign-outs to the second. At once, so that some share one however slow the machine is.
  await Promise.all(sessions.slice(1).map(signOut));

  const before = await all({ userId: account.id });
  assert.equal(before.length, 11);
  assert.ok(new Set(before.map((event) => event.occurredAt)).size < before.length, "no equal timestamps to page over");
  let next = await page({ userId: account.id, limit: "2" });
  await signOut(sessions[0]);
  const seen = next.events.map((event) => event.id);
  while (next.nextCursor) {
    next = await page({ userId: account.id, limit: "2", cursor: next.nextCursor });
    seen.push(...next.events.map((event) => event.id));
  }
  assert.equal(new Set(seen).size, seen.length, "an event was repeated");
  const skipped = before.filter((event) => !seen.includes(event.id));
  assert.deepEqual(skipped, [], "an event was skipped");
});

test("a community_admin cannot find an owner's events with any filter, and a member is refused", async () => {
  const admin = await communityAdmin();
  const owner = await ownerId();
  const account = await createUser();
  const resource = await createResource();
  const client = await entitlementClient([resource.id]);
  await signInTo(browser(ownerCredentials()), client);
  const own = await createGrant(resource.id, { userId: owner });
  const byOwner = await createGrant(resource.id, { userId: account.id });
  await deleteGrant(own.id);

  assert.ok((await all({ userId: owner, clientId: client.id })).length, "the owner sees them");
  const filters: Record<string, string>[] = [
    { userId: owner }, { clientId: client.id }, { userId: owner, category: "access" }, { userId: owner, type: "porto_sign_in" },
    { userId: owner, outcome: "success" }, { userId: owner, from: "2000-01-01T00:00:00Z" },
  ];
  for (const filter of filters) {
    // The client's registration is not about an owner account: it stays, without the actor.
    const found = (await all(filter, admin.token)).map((event) => [event.type, event.account, event.actor]);
    assert.deepEqual(found, "clientId" in filter ? [["client_registered", null, null]] : [], JSON.stringify(filter));
  }
  const visible = await all({ userId: account.id }, admin.token);
  assert.deepEqual(visible.map((event) => [event.details.grantId, event.actor]), [[byOwner.id, null]]);
  assert.ok(!JSON.stringify(await all({ category: "access" }, admin.token)).includes(owner));

  const member = await memberToken();
  expectStatus(await api("GET", path, { token: member }), 403, "forbidden");
  expectStatus(await api("GET", path), 401, "unauthorized");
});

test("invalid filters and cursors return 400", async () => {
  const token = await ownerToken();
  for (const query of [
    "category=nope", "category=access&type=porto_sign_in", "outcome=ok", "from=2026-01-01T00:00:00", "to=soon",
    "limit=101", "cursor=nonsense", "sessionId=x", "userId=a&userId=a",
  ]) {
    expectStatus(await api("GET", `${path}?${query}`, { token }), 400, "invalid_input", query);
  }
});
