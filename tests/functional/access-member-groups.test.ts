import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMember, api, communityAdmin, createGrant, createMemberGroup, createResource, createUser, deleteGrant,
  expectStatus, memberToken, missingId, ownerId, ownerToken, unique,
} from "./support";

const path = "/api/admin/member-groups";

async function members(id: string, token?: string) {
  const reply = await api("GET", `${path}/${id}/members`, { token: token ?? await ownerToken() });
  return (expectStatus(reply, 200, undefined, "list members").users as { id: string }[]).map((user) => user.id);
}

test("member groups are created, listed, read, renamed, and deleted", async () => {
  const token = await ownerToken();
  const name = `Oficina ${unique()}`;
  const created = expectStatus(await api("POST", path, { token, body: { name } }), 201).memberGroup;
  assert.equal(created.name, name);
  const listed = expectStatus(await api("GET", path, { token }), 200).memberGroups as { id: string }[];
  assert.ok(listed.some((item) => item.id === created.id));
  assert.equal(expectStatus(await api("GET", `${path}/${created.id}`, { token }), 200).memberGroup.name, name);
  const renamed = expectStatus(await api("PATCH", `${path}/${created.id}`, { token, body: { name: `${name} 2` } }), 200);
  assert.equal(renamed.memberGroup.name, `${name} 2`);
  expectStatus(await api("DELETE", `${path}/${created.id}`, { token }), 204);
  expectStatus(await api("GET", `${path}/${created.id}`, { token }), 404, "member_group_not_found");
});

test("member group names are validated and unique", async () => {
  const token = await ownerToken();
  const first = await createMemberGroup();
  const second = await createMemberGroup();
  for (const body of ["{", {}, { name: "" }, { name: "n".repeat(101) }, { name: "ok", extra: true }]) {
    expectStatus(await api("POST", path, { token, body }), 400, "invalid_input", JSON.stringify(body));
    expectStatus(await api("PATCH", `${path}/${first.id}`, { token, body }), 400, "invalid_input", JSON.stringify(body));
  }
  expectStatus(await api("POST", path, { token, body: { name: first.name } }), 409, "name_in_use");
  expectStatus(await api("PATCH", `${path}/${second.id}`, { token, body: { name: first.name } }), 409, "name_in_use");
});

test("accounts are added to and removed from a group, and repeating either changes nothing", async () => {
  const token = await ownerToken();
  const group = await createMemberGroup();
  const user = await createUser();
  const membership = `${path}/${group.id}/members/${user.id}`;
  expectStatus(await api("PUT", membership, { token }), 204);
  expectStatus(await api("PUT", membership, { token }), 204);
  assert.deepEqual(await members(group.id), [user.id]);
  expectStatus(await api("DELETE", membership, { token }), 204);
  expectStatus(await api("DELETE", membership, { token }), 204);
  assert.deepEqual(await members(group.id), []);
});

test("membership changes reject invalid query parameters, and a repeated change previews as empty", async () => {
  const token = await ownerToken();
  const group = await createMemberGroup();
  const user = await createUser();
  const membership = `${path}/${group.id}/members/${user.id}`;
  for (const method of ["PUT", "DELETE"]) {
    for (const query of ["dryRun=yes", "dryRun=", "other=1"]) {
      expectStatus(await api(method, `${membership}?${query}`, { token }), 400, "invalid_input", `${method} ${query}`);
    }
  }
  const empty = { gained: [], lost: [], gainedTotal: 0, lostTotal: 0, otherAccounts: 0 };
  assert.deepEqual(expectStatus(await api("DELETE", `${membership}?dryRun=true`, { token }), 200), empty);
  await addMember(group.id, user.id);
  assert.deepEqual(expectStatus(await api("PUT", `${membership}?dryRun=true`, { token }), 200), empty);
});

test("a group with members or grants cannot be deleted, and deleting an account removes its membership", async () => {
  const token = await ownerToken();
  const group = await createMemberGroup();
  const user = await createUser();
  await addMember(group.id, user.id);
  expectStatus(await api("DELETE", `${path}/${group.id}`, { token }), 409, "in_use");
  expectStatus(await api("DELETE", `/api/admin/users/${user.id}`, { token }), 204);
  assert.deepEqual(await members(group.id), []);
  const grant = await createGrant((await createResource()).id, { memberGroupId: group.id });
  expectStatus(await api("DELETE", `${path}/${group.id}`, { token }), 409, "in_use");
  await deleteGrant(grant.id);
  expectStatus(await api("DELETE", `${path}/${group.id}`, { token }), 204);
});

test("unknown groups and accounts are not found", async () => {
  const token = await ownerToken();
  const group = await createMemberGroup();
  const user = await createUser();
  const operations: [string, string, unknown?][] = [
    ["GET", `${path}/${missingId}`], ["PATCH", `${path}/${missingId}`, { name: unique() }], ["DELETE", `${path}/${missingId}`],
    ["GET", `${path}/${missingId}/members`], ["PUT", `${path}/${missingId}/members/${user.id}`],
    ["DELETE", `${path}/${missingId}/members/${user.id}`], ["PUT", `${path}/${group.id}/members/${missingId}`],
    ["DELETE", `${path}/${group.id}/members/${missingId}`],
  ];
  for (const [method, target, body] of operations) {
    const code = target.endsWith(`/members/${missingId}`) ? "user_not_found" : "member_group_not_found";
    expectStatus(await api(method, target, { token, body }), 404, code, `${method} ${target}`);
  }
});

test("a community_admin manages groups but neither sees nor changes an owner's membership", async () => {
  const admin = await communityAdmin();
  const created = expectStatus(await api("POST", path, { token: admin.token, body: { name: unique() } }), 201).memberGroup;
  const owner = await ownerId();
  const user = await createUser();
  const membership = `${path}/${created.id}/members/${owner}`;
  for (const suffix of ["", "?dryRun=true"]) {
    expectStatus(await api("PUT", `${membership}${suffix}`, { token: admin.token }), 404, "user_not_found");
  }
  await addMember(created.id, owner);
  await addMember(created.id, user.id);
  for (const suffix of ["", "?dryRun=true"]) {
    expectStatus(await api("DELETE", `${membership}${suffix}`, { token: admin.token }), 404, "user_not_found");
  }
  assert.deepEqual(await members(created.id, admin.token), [user.id]);
  assert.deepEqual((await members(created.id)).sort(), [owner, user.id].sort());
});

test("member group operations require a current administrator", async () => {
  const group = await createMemberGroup();
  const user = await createUser();
  const demoted = await memberToken();
  const operations: [string, string, unknown?][] = [
    ["GET", path], ["POST", path, { name: unique() }], ["GET", `${path}/${group.id}`],
    ["PATCH", `${path}/${group.id}`, { name: unique() }], ["DELETE", `${path}/${group.id}`],
    ["GET", `${path}/${group.id}/members`], ["PUT", `${path}/${group.id}/members/${user.id}`],
    ["PUT", `${path}/${group.id}/members/${user.id}?dryRun=true`], ["DELETE", `${path}/${group.id}/members/${user.id}`],
  ];
  for (const [method, target, body] of operations) {
    expectStatus(await api(method, target, { body }), 401, "unauthorized", `${method} ${target}`);
    expectStatus(await api(method, target, { token: demoted, body }), 403, "forbidden", `${method} ${target}`);
  }
});
