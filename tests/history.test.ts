import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { accessResource, memberGroup } from "../src/access/schema";
import { historyApi } from "../src/history/http";
import { categoryOf, decodeCursor, encodeCursor, historyFilter } from "../src/history/input";
import { createHistory, purgeHistory } from "../src/history/service";
import { openLocalDatabase } from "../src/identity/database";
import { historyRetentionDays } from "../src/identity/env";
import { drizzleLogger } from "../src/logging";
import { oauthClient, session } from "../src/identity/federation-schema";
import { authEvents, user } from "../src/identity/schema";
import { createIdentity } from "../src/identity/service";
import { adminLogin } from "./mfa-support";

const config = { baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900 };
const password = "test-only-account-password";
const day = 24 * 60 * 60 * 1000;

test("every event type has a category derived from it", () => {
  const categories = Object.fromEntries(authEvents.type.enumValues.map((type) => [type, categoryOf(type)]));
  assert.deepEqual(categories, {
    porto_sign_in: "authentication", federated_sign_in: "authentication", admin_sign_in: "authentication",
    porto_sign_out: "authentication", client_sign_out: "authentication",
    access_granted: "access", access_revoked: "access", member_group_joined: "access", member_group_left: "access",
    client_registered: "client", client_updated: "client", client_disabled: "client", client_enabled: "client",
    client_secret_replaced: "client", client_deleted: "client",
    mfa_enabled: "mfa", mfa_replaced: "mfa", mfa_disabled: "mfa", mfa_reset: "mfa", mfa_recovery_code_used: "mfa",
    mfa_recovery_codes_created: "mfa", mfa_failed: "mfa", mfa_locked: "mfa",
    invitation_sent: "account", invitation_canceled: "account", invitation_accepted: "account",
    email_verified: "account", email_changed: "account", password_reset_requested: "account",
    password_reset: "account", password_changed: "account",
  });
});

test("filters are validated", () => {
  const valid = [
    {}, { category: "account" }, { category: "mfa" }, { category: "access", type: "access_granted" },
    { outcome: "pending" }, { userId: "a", clientId: "b" },
    { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00.000-03:00" }, { limit: "1" }, { limit: "100" },
  ];
  for (const input of valid) assert.ok(historyFilter.safeParse(input).success, JSON.stringify(input));
  const invalid = [
    { category: "sign_in" }, { type: "login" }, { category: "access", type: "admin_sign_in" }, { outcome: "ok" },
    { userId: "" }, { clientId: "x".repeat(129) }, { from: "2026-01-01" }, { from: "2026-01-01T00:00:00" },
    { to: "yesterday" }, { to: "2026-02-30T00:00:00Z" }, { limit: "0" }, { limit: "101" }, { limit: "1.5" },
    { cursor: "" }, { sessionId: "x" },
  ];
  for (const input of invalid) assert.ok(!historyFilter.safeParse(input).success, JSON.stringify(input));
});

test("cursors keep the time and the public id, and anything else is rejected", () => {
  const id = createHash("sha256").update("an event").digest("base64url");
  assert.deepEqual(decodeCursor(encodeCursor({ occurredAt: new Date(1_700_000_000_123), id })), [1_700_000_000_123, id]);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  for (const cursor of ["nonsense", encode([1]), encode(["1", id]), encode([1, 2]), encode({}), encode([1.5, id])]) {
    assert.equal(decodeCursor(cursor), undefined, cursor);
  }
});

test("the retention period defaults to 180 days and accepts 30 to 730", (t) => {
  const original = process.env.PORTO_HISTORY_RETENTION_DAYS;
  t.after(() => {
    if (original === undefined) delete process.env.PORTO_HISTORY_RETENTION_DAYS;
    else process.env.PORTO_HISTORY_RETENTION_DAYS = original;
  });
  delete process.env.PORTO_HISTORY_RETENTION_DAYS;
  assert.equal(historyRetentionDays(), 180);
  for (const [value, days] of [["", 180], ["30", 30], ["730", 730]] as const) {
    process.env.PORTO_HISTORY_RETENTION_DAYS = value;
    assert.equal(historyRetentionDays(), days);
  }
  for (const value of ["29", "731", "0", "-30", "90.5", "1e2", "six months"]) {
    process.env.PORTO_HISTORY_RETENTION_DAYS = value;
    assert.throws(historyRetentionDays, /^Error: Missing or invalid PORTO_HISTORY_RETENTION_DAYS\..*30.*730/, value);
  }
});

async function database(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "porto-history-"));
  const db = await openLocalDatabase(`file:${join(directory, "test.db")}`);
  t.after(async () => {
    db.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await migrate(db, { migrationsFolder: "drizzle" });
  return db;
}

type NewEvent = Partial<typeof authEvents.$inferInsert> & { id: string };

async function fixture(t: TestContext) {
  const db = await database(t);
  const identity = createIdentity(db, config);
  await identity.seed(() => ({ name: "Owner", email: "owner@example.test", password }));
  const api = historyApi(identity, createHistory(db));
  const login = async (email: string) => (await adminLogin(db, config, identity, email, password)).accessToken;
  const ownerToken = await login("owner@example.test");
  const owner = await identity.authenticate(`Bearer ${ownerToken}`);
  const create = async (name: string, group: "owner" | "community_admin" | "member") =>
    (await identity.create(owner, { name, group, email: `${name}@example.test`, password })).id;
  const admin = await create("admin", "community_admin");
  const ana = await create("ana", "member");
  const tokens = { owner: ownerToken, admin: await login("admin@example.test"), member: "" };
  const demoted = await create("demoted", "community_admin");
  tokens.member = await login("demoted@example.test");
  await identity.edit(owner, demoted, { group: "member" });
  await db.delete(authEvents); // Only the events each test adds.

  const insert = async (...events: NewEvent[]) => {
    for (const event of events) {
      await db.insert(authEvents).values({
        occurredAt: new Date(), type: "porto_sign_in", source: "sso", outcome: "success", ...event,
      });
    }
  };
  async function get(query: string | Record<string, string> = "", token = tokens.owner) {
    const search = typeof query === "string" ? query : new URLSearchParams(query).toString();
    const response = await api.list(new Request(`${config.baseURL}/api/admin/auth-events?${search}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  }
  type Item = {
    id: string; occurredAt: string; category: string; type: string; source: string; outcome: string;
    account: { id: string; name: string | null } | null; actor: { id: string; name: string | null } | null;
    client: { id: string; name: string | null } | null; target: { type: string; id: string; name: string | null } | null;
    details: Record<string, string>;
  };
  async function list(query: Record<string, string> = {}, token?: string) {
    const { status, body } = await get(query, token);
    assert.equal(status, 200, JSON.stringify(body));
    return body as { events: Item[]; nextCursor: string | null };
  }
  async function all(query: Record<string, string> = {}, token?: string) {
    const events: Item[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof list>> = await list({ ...query, ...(cursor ? { cursor } : {}) }, token);
      events.push(...page.events);
      cursor = page.nextCursor;
    } while (cursor);
    return events;
  }
  return { db, identity, tokens, ids: { owner, admin, ana }, create, insert, get, list, all };
}

const publicId = (id: string) => createHash("sha256").update(id).digest("base64url");

test("an event has its names, category, and validated details, and no internal identifiers", async (t) => {
  const f = await fixture(t);
  const { owner, ana } = f.ids;
  const at = new Date("2026-03-01T10:00:00.000Z");
  const now = new Date();
  await f.db.insert(accessResource).values({ id: "res", key: "forum", name: "Forum", type: "application", createdAt: now, updatedAt: now });
  await f.db.insert(memberGroup).values({ id: "grp", name: "Workshop", createdAt: now, updatedAt: now });
  await f.db.insert(oauthClient).values({ id: "row", clientId: "site", name: "Site", redirectUris: [] });
  await f.insert(
    { id: "grant", occurredAt: at, type: "access_granted", source: "admin_api", accountId: ana, actorId: owner,
      targetType: "resource", targetId: "res", details: { grantId: "g1", resourceId: "res", sessionId: "secret", token: "x" } },
    { id: "logout:SESSION-ID:site:access:signin", occurredAt: new Date(at.getTime() - 1), type: "client_sign_out",
      accountId: ana, sessionId: "SESSION-ID", clientId: "site", details: { reason: "access_change" } },
    { id: "joined", occurredAt: new Date(at.getTime() - 2), type: "member_group_left", source: "admin_api",
      accountId: "gone", actorId: "gone-too", targetType: "member_group", targetId: "grp", details: { memberGroupId: "grp" } },
    { id: "client", occurredAt: new Date(at.getTime() - 3), type: "client_deleted", source: "admin_api", actorId: owner,
      clientId: "removed", targetType: "client", targetId: "removed", details: { password: "x" } },
  );
  const reply = await f.get();
  assert.doesNotMatch(JSON.stringify(reply.body), /SESSION-ID|secret|password|example\.test|logout:/);
  const { events, nextCursor } = await f.list();
  assert.equal(nextCursor, null);
  assert.deepEqual(events[0], {
    id: publicId("grant"), occurredAt: at.toISOString(), category: "access", type: "access_granted",
    source: "admin_api", outcome: "success", account: { id: ana, name: "ana" }, actor: { id: owner, name: "Owner" },
    client: null, target: { type: "resource", id: "res", name: "Forum" }, details: { grantId: "g1", resourceId: "res" },
  });
  assert.equal(events[1].id, publicId("logout:SESSION-ID:site:access:signin"));
  assert.deepEqual([events[1].client, events[1].details, events[1].actor, events[1].target],
    [{ id: "site", name: "Site" }, { reason: "access_change" }, null, null]);
  assert.deepEqual([events[2].account, events[2].actor, events[2].target],
    [{ id: "gone", name: null }, { id: "gone-too", name: null }, { type: "member_group", id: "grp", name: "Workshop" }]);
  assert.deepEqual([events[3].client, events[3].target, events[3].details, events[3].account],
    [{ id: "removed", name: null }, { type: "client", id: "removed", name: null }, {}, null]);
});

test("a client change shows the names of the changed fields only, as client management records them", async (t) => {
  const f = await fixture(t);
  const access = { id: "u", occurredAt: new Date(0), type: "client_updated" as const, source: "admin_api" as const };
  await f.insert({ ...access, actorId: f.ids.owner, clientId: "site", targetType: "client", targetId: "site",
    details: { changedFields: "name,redirectUris", name: "a value" } });
  assert.deepEqual((await f.list()).events[0].details, { changedFields: "name,redirectUris" });
});

test("filters combine, from is included and to is not", async (t) => {
  const f = await fixture(t);
  const { owner, ana } = f.ids;
  const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour));
  await f.insert(
    { id: "1", occurredAt: at(1), accountId: ana, outcome: "failure" },
    { id: "2", occurredAt: at(2), accountId: ana, type: "federated_sign_in", clientId: "c1" },
    { id: "3", occurredAt: at(3), type: "access_granted", accountId: null, actorId: ana },
    { id: "4", occurredAt: at(4), accountId: owner },
  );
  const found = async (query: Record<string, string>) =>
    (await f.list(query)).events.map((event) => ["1", "2", "3", "4"].find((id) => publicId(id) === event.id)).join("");
  assert.equal(await found({}), "4321");
  assert.equal(await found({ category: "access" }), "3");
  assert.equal(await found({ category: "authentication" }), "421");
  assert.equal(await found({ category: "mfa" }), "");
  assert.equal(await found({ type: "porto_sign_in" }), "41");
  assert.equal(await found({ outcome: "failure" }), "1");
  assert.equal(await found({ userId: ana }), "321", "account or actor");
  assert.equal(await found({ userId: ana, category: "authentication" }), "21");
  assert.equal(await found({ clientId: "c1" }), "2", "no such client row is needed");
  assert.equal(await found({ from: at(2).toISOString(), to: at(4).toISOString() }), "32");
  assert.equal(await found({ from: "2026-01-01T00:00:00-03:00" }), "43");
});

test("invalid filters and cursors return 400, a member 403, and a missing token 401", async (t) => {
  const f = await fixture(t);
  for (const query of [
    "category=nope", "limit=0", "from=2026-01-01", "unknown=1", "type=access_granted&type=access_granted",
    "category=access&type=porto_sign_in", "cursor=nonsense",
    `cursor=${encodeCursor({ occurredAt: new Date(0), id: publicId("no such event") })}`,
  ]) {
    const { status, body } = await f.get(query);
    assert.deepEqual([status, body.error?.code], [400, "invalid_input"], query);
  }
  assert.equal((await f.get("", f.tokens.member)).status, 403);
  assert.equal((await f.get("", "")).status, 401);
});

test("paging returns each event once, with equal timestamps and events added while paging", async (t) => {
  const f = await fixture(t);
  const at = new Date("2026-02-01T00:00:00.000Z");
  const ids = Array.from({ length: 11 }, (_, index) => `logout:session-${index}:client`);
  // Three events in each second, as the whole-second database triggers can write them.
  await f.insert(...ids.map((id, index) => ({ id, occurredAt: new Date(at.getTime() - Math.floor(index / 3) * 1000) })));
  const first = await f.list({ limit: "2" });
  await f.insert({ id: "newer" }, { id: "older", occurredAt: new Date(at.getTime() - day) });
  const seen = first.events.map((event) => event.id);
  let cursor = first.nextCursor;
  while (cursor) {
    assert.doesNotMatch(Buffer.from(cursor, "base64url").toString(), /session|logout/);
    const page = await f.list({ limit: "2", cursor });
    seen.push(...page.events.map((event) => event.id));
    cursor = page.nextCursor;
  }
  assert.deepEqual([...seen].sort(), [...ids, "older"].map(publicId).sort());
  assert.equal(new Set(seen).size, seen.length);
  const times = (await f.all({ limit: "3" })).map((event) => event.occurredAt);
  assert.equal(times.length, 13);
  assert.deepEqual(times, [...times].sort().reverse());
});

test("a community_admin cannot find an owner's events, and pages are never short", async (t) => {
  const f = await fixture(t);
  const { owner, admin, ana } = f.ids;
  const goneOwner = await f.create("former", "owner");
  const goneMember = await f.create("leaver", "member");
  const at = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, index));
  await f.insert(
    { id: "owner-account", occurredAt: at(9), accountId: owner, clientId: "c" },
    { id: "gone-owner", occurredAt: at(8), accountId: goneOwner, clientId: "c" },
    { id: "gone-member", occurredAt: at(7), accountId: goneMember, clientId: "c" },
    { id: "by-owner", occurredAt: at(6), accountId: ana, actorId: owner, clientId: "c", type: "access_granted" },
    { id: "by-gone-owner", occurredAt: at(5), accountId: ana, actorId: goneOwner, type: "access_revoked" },
    { id: "by-admin", occurredAt: at(4), accountId: ana, actorId: admin, type: "access_granted" },
    { id: "owner-account-2", occurredAt: at(3), accountId: owner, actorId: admin, type: "access_granted" },
    { id: "unknown-account", occurredAt: at(2), accountId: null, outcome: "failure" },
    { id: "group-grant", occurredAt: at(1), accountId: null, actorId: owner, type: "access_granted" },
  );
  await f.identity.remove(owner, goneOwner);
  await f.identity.remove(owner, goneMember);

  const visible = ["by-owner", "by-gone-owner", "by-admin", "unknown-account", "group-grant"].map(publicId);
  const events = await f.all({}, f.tokens.admin);
  assert.deepEqual(events.map((event) => event.id), visible);
  assert.deepEqual(events.map((event) => event.actor?.id ?? null), [null, null, admin, null, null]);
  assert.doesNotMatch(JSON.stringify(events), new RegExp(`${owner}|${goneOwner}|${goneMember}|Owner`));

  const page = await f.list({ limit: "4" }, f.tokens.admin);
  assert.equal(page.events.length, 4, "hidden events are filtered before the limit");
  assert.equal((await f.list({ limit: "5" }, f.tokens.admin)).nextCursor, null, "hidden events are not counted");

  for (const userId of [owner, goneOwner, goneMember]) {
    assert.deepEqual(await f.all({ userId }, f.tokens.admin), [], "not even as actor");
  }
  assert.equal((await f.all({ userId: admin }, f.tokens.admin)).length, 1);
  assert.equal((await f.all({ userId: ana }, f.tokens.admin)).length, 3);
  assert.deepEqual((await f.all({ clientId: "c" }, f.tokens.admin)).map((event) => event.id), [publicId("by-owner")]);
  const others: Record<string, string>[] = [
    { category: "access" }, { type: "porto_sign_in" }, { outcome: "success" }, { from: at(0).toISOString() },
  ];
  for (const query of others) {
    for (const event of await f.all(query, f.tokens.admin)) assert.ok(visible.includes(event.id), JSON.stringify(query));
  }

  const everything = await f.all();
  assert.equal(everything.length, 9);
  assert.equal((await f.all({ userId: goneOwner })).length, 2);
  assert.deepEqual(everything[1].account, { id: goneOwner, name: null });
  assert.deepEqual(everything[3].actor, { id: owner, name: "Owner" });
});

test("the purge deletes only expired events, in batches, and keeps sign-ins of live sessions", async (t) => {
  const db = await database(t);
  const identity = createIdentity(db, config);
  await identity.seed(() => ({ name: "Owner", email: "owner@example.test", password }));
  const [{ id: userId }] = await db.select({ id: user.id }).from(user);
  const now = new Date("2026-06-01T00:00:00.000Z");
  const ago = (days: number, extra = 0) => new Date(now.getTime() - days * day + extra);
  await db.insert(session).values({
    id: "live", token: "live-token", userId, createdAt: ago(40), updatedAt: ago(40), expiresAt: ago(-1),
  });
  await db.delete(authEvents);
  const event = (id: string, occurredAt: Date, more: Partial<typeof authEvents.$inferInsert> = {}) =>
    ({ id, occurredAt, type: "porto_sign_in" as const, source: "sso" as const, outcome: "success" as const, ...more });
  await db.insert(authEvents).values([
    ...Array.from({ length: 7 }, (_, index) => event(`expired-${index}`, ago(30, -1 - index))),
    event("on-the-limit", ago(30)),
    event("recent", ago(1)),
    event("live-sign-in", ago(40), { type: "federated_sign_in", sessionId: "live" }),
    event("ended-sign-in", ago(40), { type: "federated_sign_in", sessionId: "ended" }),
  ]);
  assert.equal(await purgeHistory(db, 30, { now, batchSize: 3 }), 8);
  const left = async () => (await db.select({ id: authEvents.id }).from(authEvents)).map(({ id }) => id).sort();
  assert.deepEqual(await left(), ["live-sign-in", "on-the-limit", "recent"]);
  assert.equal(await purgeHistory(db, 30, { now, batchSize: 3 }), 0, "safe to run twice");
  await db.delete(session).where(eq(session.id, "live"));
  assert.equal(await purgeHistory(db, 30, { now }), 1);
});

test("with 100,000 events every query reads through an index", async (t) => {
  const f = await fixture(t);
  const { owner, ana } = f.ids;
  // Mostly sign-ins, with three events in each second and a rare actor, client, type, and outcome.
  await f.db.run(sql`
    with recursive n(i) as (select 1 union all select i + 1 from n where i < 100000)
    insert into auth_events (id, occurred_at, type, source, outcome, account_id, actor_id, client_id)
    select 'event-' || i, ${Date.UTC(2026, 0, 1)} + (i / 3) * 1000,
      case when i % 5000 = 0 then 'access_granted' when i % 2 = 0 then 'porto_sign_in' else 'federated_sign_in' end,
      'sso', case when i % 997 = 0 then 'failure' else 'success' end,
      case when i % 10 = 0 then ${owner} when i % 1000 = 1 then ${ana} else 'account-' || (i % 500) end,
      case when i % 5000 = 0 then ${ana} end, case when i % 2 = 1 then 'client-' || (i % 50) end
    from n`);

  const queries: { query: string; params: unknown[] }[] = [];
  t.mock.method(drizzleLogger, "logQuery", (query: string, params: unknown[]) => { queries.push({ query, params }); });
  const filters: Record<string, string>[] = [
    {}, { userId: ana }, { userId: "account-7" }, { clientId: "client-7" }, { type: "access_granted" },
    { category: "authentication" }, { category: "access" }, { outcome: "failure" },
    { from: "2026-01-01T01:00:00Z", to: "2026-01-01T02:00:00Z" },
  ];
  for (const [role, token] of [["owner", f.tokens.owner], ["community_admin", f.tokens.admin]] as const) {
    for (const filter of filters) {
      const label = `${role} ${JSON.stringify(filter)}`;
      queries.length = 0;
      const started = performance.now();
      const first = await f.list(filter, token);
      if (first.nextCursor) await f.list({ ...filter, cursor: first.nextCursor }, token);
      const elapsed = performance.now() - started;
      // Most accounts here no longer exist, so their events are hidden from a community_admin.
      if (role === "owner") assert.ok(first.events.length, label);
      // A generous ceiling for a loaded machine; the plans below are the real check.
      assert.ok(elapsed < 2000, `${label}: ${elapsed.toFixed(0)} ms for two pages`);
      const reads = queries.filter(({ query }) => /from "auth_events"/.test(query));
      for (const { query, params } of reads) {
        const plan = await f.db.$client.execute({ sql: `explain query plan ${query}`, args: params as string[] });
        const details = plan.rows.map((row) => String(row.detail));
        const history = details.filter((detail) => /\bauth_events\b/.test(detail));
        assert.ok(history.length && history.every((detail) => /USING (COVERING )?INDEX auth_events_/.test(detail)),
          `${label}: ${details.join("; ")}`);
      }
      t.diagnostic(`${label}: ${elapsed.toFixed(1)} ms`);
    }
  }

  queries.length = 0;
  const started = performance.now();
  assert.equal(await purgeHistory(f.db, 30, { now: new Date(Date.UTC(2026, 0, 31, 2)) }), 21_599);
  t.diagnostic(`purge of 21,599 events: ${(performance.now() - started).toFixed(1)} ms`);
  const [{ query, params }] = queries;
  const plan = await f.db.$client.execute({ sql: `explain query plan ${query}`, args: params as string[] });
  assert.match(plan.rows.map((row) => String(row.detail)).join("; "), /auth_events_time_idx \(occurred_at<\?\)/);
});
