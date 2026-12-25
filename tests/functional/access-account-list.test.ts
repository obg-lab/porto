// Spec 004, account list: search, filters, and pagination.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMember, api, communityAdmin, createGrant, createMemberGroup, createResource, createUser, expectStatus,
  memberToken, ownerCredentials, ownerId, ownerToken, unique, type User,
} from "./support";

async function page(parameters: Record<string, string>, token?: string) {
  const reply = await api("GET", `/api/admin/users?${new URLSearchParams(parameters)}`, { token: token ?? await ownerToken() });
  const body = expectStatus(reply, 200, undefined, `list ${new URLSearchParams(parameters)}`);
  return body as { users: { id: string; email: string }[]; nextCursor: string | null };
}

const emails = (list: { email: string }[]) => list.map((user) => user.email);

async function walk(parameters: Record<string, string>, token?: string) {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const result: Awaited<ReturnType<typeof page>> = await page(cursor ? { ...parameters, cursor } : parameters, token);
    pages.push(emails(result.users));
    cursor = result.nextCursor;
    assert.ok(pages.length < 20, "the cursor does not end");
  } while (cursor);
  return pages;
}

const marker = unique();
let people: Promise<User[]> | undefined;
// Five accounts whose emails sort as 0..4, shared by the tests below.
const fivePeople = () => people ??= Promise.all([0, 1, 2, 3, 4].map((index) =>
  createUser(index === 4 ? "community_admin" : "member", `Pessoa ${index} N${marker}`, `${index}-${marker}@example.test`)));

test("q matches part of a name or of an email", async () => {
  const users = await fivePeople();
  assert.deepEqual(emails((await page({ q: `-${marker}@` })).users), emails(users));
  assert.deepEqual(emails((await page({ q: `2 N${marker}` })).users), [users[2].email]);
  assert.deepEqual(await page({ q: `nobody-${unique()}` }), { users: [], nextCursor: null });
  assert.deepEqual((await page({ q: "%", group: "member" })).users.filter((user) => !user.email.includes("%")), []);
});

test("group, memberGroupId, and resourceId filter the list and combine", async () => {
  const users = await fivePeople();
  const group = await createMemberGroup();
  const resource = await createResource();
  await addMember(group.id, users[1].id);
  await addMember(group.id, users[2].id);
  await createGrant(resource.id, { memberGroupId: group.id });
  await createGrant(resource.id, { userId: users[2].id });
  await createGrant(resource.id, { userId: users[4].id });
  const ids = async (parameters: Record<string, string>) => (await page(parameters)).users.map((user) => user.id);
  assert.deepEqual(await ids({ q: marker, group: "community_admin" }), [users[4].id]);
  assert.deepEqual(await ids({ memberGroupId: group.id }), [users[1].id, users[2].id]);
  assert.deepEqual(await ids({ resourceId: resource.id }), [users[1].id, users[2].id, users[4].id]);
  assert.deepEqual(await ids({ resourceId: resource.id, memberGroupId: group.id, group: "member" }), [users[1].id, users[2].id]);
  assert.deepEqual(await walk({ resourceId: resource.id, limit: "2" }), [emails([users[1], users[2]]), emails([users[4]])]);
});

test("cursors walk the whole list once, in email order", async () => {
  const users = emails(await fivePeople());
  assert.deepEqual(await walk({ q: marker, limit: "2" }), [users.slice(0, 2), users.slice(2, 4), users.slice(4)]);
  assert.deepEqual(await walk({ q: marker, limit: "5" }), [users]);
  assert.deepEqual(await walk({ q: marker, limit: "100" }), [users]);
});

test("a page has 50 accounts by default", async () => {
  const batch = unique();
  for (let start = 0; start < 51; start += 10) {
    await Promise.all(Array.from({ length: Math.min(10, 51 - start) }, (_, index) =>
      createUser("member", `Bulk ${start + index}`, `${batch}-${start + index}@example.test`)));
  }
  const first = await page({ q: batch });
  assert.equal(first.users.length, 50);
  assert.equal(typeof first.nextCursor, "string");
  const last = await page({ q: batch, cursor: first.nextCursor! });
  assert.deepEqual([last.users.length, last.nextCursor], [1, null]);
});

test("invalid list parameters are rejected", async () => {
  const token = await ownerToken();
  for (const query of ["limit=0", "limit=101", "limit=-1", "limit=abc", "limit=1.5", "group=visitor", "cursor=%21%21not-a-cursor"]) {
    expectStatus(await api("GET", `/api/admin/users?${query}`, { token }), 400, "invalid_input", query);
  }
});

test("a community_admin never finds owners, whatever the filters", async () => {
  const admin = await communityAdmin();
  const owner = await ownerId();
  const group = await createMemberGroup();
  const resource = await createResource();
  await addMember(group.id, owner);
  await createGrant(resource.id, { userId: owner });
  for (const parameters of [
    { q: ownerCredentials().email }, { group: "owner" }, { memberGroupId: group.id }, { resourceId: resource.id },
  ] as Record<string, string>[]) {
    assert.deepEqual(await page(parameters, admin.token), { users: [], nextCursor: null }, JSON.stringify(parameters));
  }
});

test("listing with filters requires a current administrator", async () => {
  expectStatus(await api("GET", "/api/admin/users?q=a&limit=1"), 401, "unauthorized");
  expectStatus(await api("GET", "/api/admin/users?q=a&limit=1", { token: await memberToken() }), 403, "forbidden");
});
