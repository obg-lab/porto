// Spec 004: grants, previews, effective access, and the history of changes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@libsql/client";
import {
  accessOf, addMember, api, communityAdmin, createGrant, createMemberGroup, createResource, createUser, deleteGrant,
  expectStatus, memberToken, missingId, ownerId, ownerToken, setting,
} from "./support";

const path = "/api/admin/grants";

async function grants(query: string, token?: string) {
  const reply = await api("GET", `${path}${query}`, { token: token ?? await ownerToken() });
  return expectStatus(reply, 200, undefined, "list grants").grants as { id: string; userId?: string; resourceId: string }[];
}

async function preview(method: string, target: string, body?: unknown, token?: string) {
  const reply = await api(method, `${target}?dryRun=true`, { token: token ?? await ownerToken(), body });
  return expectStatus(reply, 200, undefined, `preview ${method} ${target}`);
}

type Change = { userId: string; resourceId: string };
const pairs = (list: Change[]) => list.map(({ userId, resourceId }) => `${userId} ${resourceId}`).sort();
function assertPreview(body: any, gained: Change[], lost: Change[], otherAccounts = 0) { // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(
    { gained: pairs(body.gained), lost: pairs(body.lost), gainedTotal: body.gainedTotal, lostTotal: body.lostTotal, otherAccounts: body.otherAccounts },
    { gained: pairs(gained), lost: pairs(lost), gainedTotal: gained.length, lostTotal: lost.length, otherAccounts },
  );
}

test("grants to accounts and groups are created, filtered, and removed", async () => {
  const token = await ownerToken();
  const resource = await createResource();
  const user = await createUser();
  const group = await createMemberGroup();
  const direct = await createGrant(resource.id, { userId: user.id });
  const viaGroup = await createGrant(resource.id, { memberGroupId: group.id });
  assert.deepEqual([direct.resourceId, direct.userId, direct.memberGroupId ?? null], [resource.id, user.id, null]);
  assert.deepEqual([viaGroup.resourceId, viaGroup.userId ?? null, viaGroup.memberGroupId], [resource.id, null, group.id]);

  const ids = async (query: string) => (await grants(query)).map((grant) => grant.id).sort();
  assert.deepEqual(await ids(`?resourceId=${resource.id}`), [direct.id, viaGroup.id].sort());
  assert.deepEqual(await ids(`?userId=${user.id}`), [direct.id]);
  assert.deepEqual(await ids(`?memberGroupId=${group.id}`), [viaGroup.id]);
  assert.ok((await ids("")).includes(direct.id));

  expectStatus(await api("DELETE", `${path}/${direct.id}`, { token }), 204);
  expectStatus(await api("DELETE", `${path}/${direct.id}`, { token }), 404, "grant_not_found");
  assert.deepEqual(await ids(`?resourceId=${resource.id}`), [viaGroup.id]);
});

test("a grant needs a resource and exactly one existing target, and is unique", async () => {
  const token = await ownerToken();
  const resource = await createResource();
  const user = await createUser();
  const group = await createMemberGroup();
  for (const body of [
    "{", {}, { resourceId: resource.id }, { userId: user.id },
    { resourceId: resource.id, userId: user.id, memberGroupId: group.id },
    { resourceId: resource.id, userId: user.id, extra: true },
  ]) {
    expectStatus(await api("POST", path, { token, body }), 400, "invalid_input", JSON.stringify(body));
  }
  for (const [body, code] of [
    [{ resourceId: missingId, userId: user.id }, "resource_not_found"],
    [{ resourceId: resource.id, userId: missingId }, "user_not_found"],
    [{ resourceId: resource.id, memberGroupId: missingId }, "member_group_not_found"],
  ] as const) {
    expectStatus(await api("POST", path, { token, body }), 404, code);
    expectStatus(await api("POST", `${path}?dryRun=true`, { token, body }), 404, code);
  }
  expectStatus(await api("DELETE", `${path}/${missingId}`, { token }), 404, "grant_not_found");
  for (const query of ["other=1", "dryRun=true"]) {
    expectStatus(await api("GET", `${path}?${query}`, { token }), 400, "invalid_input", query);
  }
  for (const query of ["dryRun=1", "other=1"]) {
    const body = { resourceId: resource.id, userId: user.id };
    expectStatus(await api("POST", `${path}?${query}`, { token, body }), 400, "invalid_input", query);
    expectStatus(await api("DELETE", `${path}/${missingId}?${query}`, { token }), 400, "invalid_input", query);
  }
  for (const [filter, code] of [["resourceId", "resource_not_found"], ["userId", "user_not_found"], ["memberGroupId", "member_group_not_found"]]) {
    expectStatus(await api("GET", `${path}?${filter}=${missingId}`, { token }), 404, code);
  }

  const concurrent = await Promise.all([1, 2].map(() => api("POST", path, { token, body: { resourceId: resource.id, userId: user.id } })));
  assert.deepEqual(concurrent.map((reply) => reply.status).sort(), [201, 409]);
  await createGrant(resource.id, { memberGroupId: group.id });
  for (const target of [{ userId: user.id }, { memberGroupId: group.id }]) {
    expectStatus(await api("POST", path, { token, body: { resourceId: resource.id, ...target } }), 409, "grant_exists");
  }
});

test("any administrator can grant access to their own account", async () => {
  const admin = await communityAdmin();
  const resource = await createResource();
  expectStatus(await api("POST", path, { token: admin.token, body: { resourceId: resource.id, userId: admin.id } }), 201);
  assert.equal((await accessOf(admin.id, resource.id)).entitled, true);
});

test("effective access lists every resource with the reasons that apply", async () => {
  const granted = await createResource();
  const other = await createResource();
  const user = await createUser();
  const group = await createMemberGroup();
  assert.deepEqual(await accessOf(user.id, granted.id), {
    resource: { id: granted.id, key: granted.key, name: granted.name }, entitled: false, reasons: [],
  });
  const direct = await createGrant(granted.id, { userId: user.id });
  const viaGroup = await createGrant(granted.id, { memberGroupId: group.id });
  await addMember(group.id, user.id);
  const entry = await accessOf(user.id, granted.id);
  assert.equal(entry.entitled, true);
  assert.deepEqual(entry.reasons.sort((a, b) => a.type.localeCompare(b.type)), [
    { type: "direct", grantId: direct.id },
    { type: "member_group", grantId: viaGroup.id, memberGroup: { id: group.id, name: group.name } },
  ]);
  assert.equal((await accessOf(user.id, other.id)).entitled, false);
  expectStatus(await api("GET", `/api/admin/users/${missingId}/access`, { token: await ownerToken() }), 404, "user_not_found");
});

test("previews report only real changes and save nothing", async () => {
  const token = await ownerToken();
  const resource = await createResource();
  const user = await createUser();
  const group = await createMemberGroup();
  const change = { userId: user.id, resourceId: resource.id };
  const membership = `/api/admin/member-groups/${group.id}/members/${user.id}`;

  assertPreview(await preview("POST", path, { resourceId: resource.id, userId: user.id }), [change], []);
  assert.deepEqual(await grants(`?resourceId=${resource.id}`), []);
  const viaGroup = await createGrant(resource.id, { memberGroupId: group.id });
  assertPreview(await preview("PUT", membership), [change], []);
  assert.equal((await accessOf(user.id, resource.id)).entitled, false);
  await addMember(group.id, user.id);
  assertPreview(await preview("DELETE", membership), [], [change]);
  assert.equal((await accessOf(user.id, resource.id)).entitled, true);

  // A second way in: adding it gains nothing, and removing either loses nothing.
  assertPreview(await preview("POST", path, { resourceId: resource.id, userId: user.id }), [], []);
  const direct = await createGrant(resource.id, { userId: user.id });
  assertPreview(await preview("DELETE", `${path}/${direct.id}`), [], []);
  assertPreview(await preview("DELETE", `${path}/${viaGroup.id}`), [], []);
  assertPreview(await preview("DELETE", membership), [], []);
  assert.equal((await grants(`?resourceId=${resource.id}`)).length, 2);
  await deleteGrant(direct.id);
  assert.equal((await accessOf(user.id, resource.id)).entitled, true);
  assertPreview(await preview("DELETE", `${path}/${viaGroup.id}`), [], [change]);

  // A preview runs the same checks as the change.
  expectStatus(await api("POST", `${path}?dryRun=true`, { token, body: { resourceId: resource.id, memberGroupId: group.id } }), 409, "grant_exists");
  expectStatus(await api("POST", `${path}?dryRun=true`, { token, body: {} }), 400, "invalid_input");
  expectStatus(await api("DELETE", `${path}/${missingId}?dryRun=true`, { token }), 404, "grant_not_found");
});

test("a preview returns at most 100 entries and the total", async () => {
  const token = await ownerToken();
  const group = await createMemberGroup();
  const user = await createUser();
  for (let start = 0; start < 101; start += 10) {
    await Promise.all(Array.from({ length: Math.min(10, 101 - start) }, async () => {
      await createGrant((await createResource()).id, { memberGroupId: group.id });
    }));
  }
  const body = await preview("PUT", `/api/admin/member-groups/${group.id}/members/${user.id}`, undefined, token);
  assert.deepEqual([body.gained.length, body.gainedTotal, body.lost.length, body.lostTotal], [100, 101, 0, 0]);
});

test("a community_admin cannot grant to, preview, or read an owner", async () => {
  const admin = await communityAdmin();
  const owner = await ownerId();
  const resource = await createResource();
  const body = { resourceId: resource.id, userId: owner };
  for (const suffix of ["", "?dryRun=true"]) {
    expectStatus(await api("POST", `${path}${suffix}`, { token: admin.token, body }), 404, "user_not_found");
  }
  const grant = await createGrant(resource.id, { userId: owner });
  for (const suffix of ["", "?dryRun=true"]) {
    expectStatus(await api("DELETE", `${path}/${grant.id}${suffix}`, { token: admin.token }), 404, "grant_not_found");
  }
  expectStatus(await api("GET", `${path}?userId=${owner}`, { token: admin.token }), 404, "user_not_found");
  expectStatus(await api("GET", `/api/admin/users/${owner}/access`, { token: admin.token }), 404, "user_not_found");
  assert.deepEqual(await grants(`?resourceId=${resource.id}`, admin.token), []);

  const group = await createMemberGroup();
  const user = await createUser();
  await addMember(group.id, owner);
  await addMember(group.id, user.id);
  const other = await createResource();
  assertPreview(
    await preview("POST", path, { resourceId: other.id, memberGroupId: group.id }, admin.token),
    [{ userId: user.id, resourceId: other.id }], [], 1,
  );
});

test("grant and access operations require a current administrator", async () => {
  const resource = await createResource();
  const user = await createUser();
  const grant = await createGrant(resource.id, { userId: user.id });
  const demoted = await memberToken();
  const body = { resourceId: resource.id, userId: user.id };
  const operations: [string, string, unknown?][] = [
    ["GET", path], ["POST", path, body], ["POST", `${path}?dryRun=true`, body], ["DELETE", `${path}/${grant.id}`],
    ["DELETE", `${path}/${grant.id}?dryRun=true`], ["GET", `/api/admin/users/${user.id}/access`],
  ];
  for (const [method, target, input] of operations) {
    expectStatus(await api(method, target, { body: input }), 401, "unauthorized", `${method} ${target}`);
    expectStatus(await api(method, target, { token: demoted, body: input }), 403, "forbidden", `${method} ${target}`);
  }
});

// No REST operation reads the history before Spec 007, so this reads the disposable database.
test("access and membership changes are recorded with the actor, and repeats and previews are not", async () => {
  const actor = await communityAdmin();
  const resource = await createResource();
  const user = await createUser();
  const group = await createMemberGroup();
  const membership = `/api/admin/member-groups/${group.id}/members/${user.id}`;
  await preview("PUT", membership, undefined, actor.token);
  for (const method of ["PUT", "PUT", "DELETE", "DELETE"]) {
    expectStatus(await api(method, membership, { token: actor.token }), 204);
  }
  const body = { resourceId: resource.id, userId: user.id };
  await preview("POST", path, body, actor.token);
  const grant = expectStatus(await api("POST", path, { token: actor.token, body }), 201).grant;
  expectStatus(await api("DELETE", `${path}/${grant.id}`, { token: actor.token }), 204);

  const database = createClient({ url: setting("PORTO_TEST_DATABASE_URL") });
  try {
    const { rows } = await database.execute({
      sql: "select type, account_id, target_type, target_id from auth_events where actor_id = ?", args: [actor.id],
    });
    assert.deepEqual(rows.map((row) => row.type).sort(),
      ["access_granted", "access_revoked", "member_group_joined", "member_group_left"]);
    for (const row of rows) {
      assert.equal(row.account_id, user.id, `${row.type} account`);
      assert.ok(row.target_type && row.target_id, `${row.type} target`);
    }
  } finally {
    database.close();
  }
});
