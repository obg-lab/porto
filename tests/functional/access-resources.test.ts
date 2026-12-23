// Spec 004, resources. The single `api` resource an installation can have is created in access-mcp.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  api, communityAdmin, createGrant, createResource, createUser, deleteGrant, entitlementClient, expectStatus,
  memberToken, missingId, ownerToken, registerClient, resourceInput, setting, unique,
} from "./support";

const path = "/api/admin/resources";

test("resources are created, listed, read, changed, and deleted", async () => {
  const token = await ownerToken();
  const input = resourceInput({ url: "https://forum.example.test/private" });
  const created = expectStatus(await api("POST", path, { token, body: input }), 201).resource;
  const pick = (item: Record<string, unknown>) =>
    ({ key: item.key, name: item.name, type: item.type, url: item.url, audience: item.audience ?? null });
  assert.deepEqual(pick(created), { ...input, audience: null });

  const listed = expectStatus(await api("GET", path, { token }), 200).resources as { id: string }[];
  assert.ok(listed.some((item) => item.id === created.id));
  assert.deepEqual(pick(expectStatus(await api("GET", `${path}/${created.id}`, { token }), 200).resource), pick(created));
  const changed = expectStatus(await api("PATCH", `${path}/${created.id}`, {
    token, body: { name: "Renamed", url: "https://forum.example.test/other" },
  }), 200).resource;
  assert.deepEqual([changed.name, changed.url, changed.key], ["Renamed", "https://forum.example.test/other", input.key]);
  expectStatus(await api("DELETE", `${path}/${created.id}`, { token }), 204);
  expectStatus(await api("GET", `${path}/${created.id}`, { token }), 404, "resource_not_found");
});

test("a community_admin manages resources", async () => {
  const { token } = await communityAdmin();
  const created = expectStatus(await api("POST", path, { token, body: resourceInput() }), 201).resource;
  expectStatus(await api("GET", path, { token }), 200);
  expectStatus(await api("GET", `${path}/${created.id}`, { token }), 200);
  expectStatus(await api("PATCH", `${path}/${created.id}`, { token, body: { name: "By community_admin" } }), 200);
  expectStatus(await api("DELETE", `${path}/${created.id}`, { token }), 204);
});

test("resource fields are validated", async () => {
  const token = await ownerToken();
  const invalid: [string, unknown][] = [
    ["malformed JSON", "{"],
    ["no key", { name: "x", type: "application" }],
    ["empty key", resourceInput({ key: "" })],
    ["uppercase key", resourceInput({ key: `Upper-${unique()}` })],
    ["underscore in key", resourceInput({ key: `a_${unique()}` })],
    ["space in key", resourceInput({ key: `a ${unique()}` })],
    ["65 character key", resourceInput({ key: unique().padEnd(65, "a") })],
    ["empty name", resourceInput({ name: "" })],
    ["101 character name", resourceInput({ name: "n".repeat(101) })],
    ["no type", resourceInput({ type: undefined })],
    ["unknown type", resourceInput({ type: "website" })],
    ["http url", resourceInput({ url: "http://forum.example.test" })],
    ["not a url", resourceInput({ url: "forum" })],
    ["application with audience", resourceInput({ audience: setting("PORTO_TEST_MCP_RESOURCE_URL") })],
    ["api without audience", resourceInput({ type: "api" })],
    ["api with an unapproved audience", resourceInput({ type: "api", audience: "https://other.example.test/mcp" })],
    ["unknown field", resourceInput({ extra: true })],
  ];
  for (const [label, body] of invalid) {
    expectStatus(await api("POST", path, { token, body }), 400, "invalid_input", label);
  }
  await createResource({ key: unique().padEnd(64, "a"), name: "n".repeat(100) });
});

test("key and type cannot change, and a change needs at least one valid field", async () => {
  const token = await ownerToken();
  const resource = await createResource();
  for (const body of [{}, { key: `other-${unique()}` }, { type: "api" }, { name: "" }, { url: "http://x.example.test" }, "{"]) {
    expectStatus(await api("PATCH", `${path}/${resource.id}`, { token, body }), 400, "invalid_input", JSON.stringify(body));
  }
});

test("url can be cleared", async () => {
  const token = await ownerToken();
  const resource = await createResource({ url: "https://forum.example.test" });
  const changed = expectStatus(await api("PATCH", `${path}/${resource.id}`, { token, body: { url: null } }), 200);
  assert.equal(changed.resource.url, null);
});

test("a duplicate key is a conflict, also when two requests race", async () => {
  const token = await ownerToken();
  const resource = await createResource();
  expectStatus(await api("POST", path, { token, body: resourceInput({ key: resource.key }) }), 409, "key_in_use");
  const raced = resourceInput();
  const replies = await Promise.all([1, 2].map(() => api("POST", path, { token, body: raced })));
  assert.deepEqual(replies.map((reply) => reply.status).sort(), [201, 409]);
});

test("a resource with grants or linked clients cannot be deleted", async () => {
  const token = await ownerToken();
  const granted = await createResource();
  const grant = await createGrant(granted.id, { userId: (await createUser()).id });
  expectStatus(await api("DELETE", `${path}/${granted.id}`, { token }), 409, "in_use");
  await deleteGrant(grant.id);
  expectStatus(await api("DELETE", `${path}/${granted.id}`, { token }), 204);

  const linked = await createResource();
  await entitlementClient([linked.id]);
  expectStatus(await api("DELETE", `${path}/${linked.id}`, { token }), 409, "in_use");
});

test("unknown resources are not found", async () => {
  const token = await ownerToken();
  expectStatus(await api("GET", `${path}/${missingId}`, { token }), 404, "resource_not_found");
  expectStatus(await api("PATCH", `${path}/${missingId}`, { token, body: { name: "x" } }), 404, "resource_not_found");
  expectStatus(await api("DELETE", `${path}/${missingId}`, { token }), 404, "resource_not_found");
});

test("resource operations require a current administrator", async () => {
  const resource = await createResource();
  const demoted = await memberToken();
  const operations: [string, string, unknown?][] = [
    ["GET", path], ["POST", path, resourceInput()], ["GET", `${path}/${resource.id}`],
    ["PATCH", `${path}/${resource.id}`, { name: "x" }], ["DELETE", `${path}/${resource.id}`],
  ];
  for (const [method, target, body] of operations) {
    expectStatus(await api(method, target, { body }), 401, "unauthorized", `${method} ${target}`);
    expectStatus(await api(method, target, { token: "not-a-token", body }), 401, "unauthorized", `${method} ${target}`);
    expectStatus(await api(method, target, { token: demoted, body }), 403, "forbidden", `${method} ${target}`);
  }
});

test("accessResourceIds at registration links only application resources to clients allowed entitlements", async () => {
  const token = await ownerToken();
  const resource = await createResource();
  await entitlementClient([resource.id]);
  await registerClient({ accessResourceIds: [] });
  const base = {
    name: "Client", redirectUris: ["https://app.example.test/callback"], allowedScopes: ["openid", "entitlements"],
    backchannelLogoutUri: "https://app.example.test/logout",
  };
  for (const [label, body] of [
    ["unknown resource", { ...base, accessResourceIds: [missingId] }],
    ["without the entitlements scope", { ...base, allowedScopes: ["openid"], accessResourceIds: [resource.id] }],
    ["not a list", { ...base, accessResourceIds: resource.id }],
  ] as const) {
    expectStatus(await api("POST", "/api/admin/oidc/clients", { token, body }), 400, "invalid_input", label);
  }
});
