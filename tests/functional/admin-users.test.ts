import assert from "node:assert/strict";
import { test } from "node:test";
import {
  api, communityAdmin, createUser, expectStatus, login, memberToken, missingId, ownerCredentials, ownerId,
  ownerToken, unique,
} from "./support";
import { withCode } from "./mfa-support";

test("POST /api/admin/auth/login issues a Bearer token and rejects bad input and members", async () => {
  const body = expectStatus(await withCode(ownerCredentials().email, (totp) =>
    api("POST", "/api/admin/auth/login", { body: { ...ownerCredentials(), totp } })), 200);
  assert.equal(body.tokenType, "Bearer");
  assert.equal(body.expiresIn, 900);
  assert.equal(typeof body.accessToken, "string");

  for (const invalid of ["{", { email: "owner@example.test" }, { ...ownerCredentials(), extra: true }]) {
    expectStatus(await api("POST", "/api/admin/auth/login", { body: invalid }), 400, "invalid_input");
  }
  expectStatus(await api("POST", "/api/admin/auth/login", {
    body: { email: ownerCredentials().email, password: "not-the-password" },
  }), 401, "invalid_credentials");
  const member = await createUser("member");
  expectStatus(await api("POST", "/api/admin/auth/login", {
    body: { email: member.email, password: member.password },
  }), 403, "forbidden");
});

test("an account is created, listed, read, edited, and deleted", async () => {
  const token = await ownerToken();
  const marker = unique();
  const created = await createUser("member", "Ana Functional", `ana-${marker}@example.test`);
  const view = { id: created.id, name: "Ana Functional", email: created.email, group: "member", mfaEnabled: false };

  const listed = expectStatus(await api("GET", `/api/admin/users?q=${marker}`, { token }), 200);
  assert.deepEqual(listed.users, [view]);
  assert.deepEqual(expectStatus(await api("GET", `/api/admin/users/${created.id}`, { token }), 200).user, view);
  const edited = expectStatus(await api("PATCH", `/api/admin/users/${created.id}`, { token, body: { name: "Ana Lima" } }), 200);
  assert.deepEqual(edited.user, { ...view, name: "Ana Lima" });
  expectStatus(await api("DELETE", `/api/admin/users/${created.id}`, { token }), 204);
  expectStatus(await api("GET", `/api/admin/users/${created.id}`, { token }), 404, "user_not_found");
});

test("account operations reject missing, invalid, and demoted tokens", async () => {
  const demoted = await memberToken();
  const operations = [
    ["GET", "/api/admin/users"], ["POST", "/api/admin/users"], ["GET", `/api/admin/users/${missingId}`],
    ["PATCH", `/api/admin/users/${missingId}`], ["DELETE", `/api/admin/users/${missingId}`],
  ];
  const body = { name: "Someone", email: `${unique()}@example.test`, password: "long-enough-password", group: "member" };
  for (const [method, path] of operations) {
    const input = method === "POST" ? body : method === "PATCH" ? { name: "Changed" } : undefined;
    for (const token of [undefined, "not-a-token"]) {
      const reply = await api(method, path, { token, body: input });
      expectStatus(reply, 401, "unauthorized", `${method} ${path}`);
      assert.equal(reply.headers.get("www-authenticate"), "Bearer");
    }
    expectStatus(await api(method, path, { token: demoted, body: input }), 403, "forbidden", `${method} ${path}`);
  }
});

test("account operations report invalid input, missing accounts, and conflicts", async () => {
  const token = await ownerToken();
  const user = await createUser("member");
  expectStatus(await api("POST", "/api/admin/users", { token, body: { name: "x" } }), 400, "invalid_input");
  expectStatus(await api("PATCH", `/api/admin/users/${user.id}`, { token, body: {} }), 400, "invalid_input");
  expectStatus(await api("POST", "/api/admin/users", {
    token, body: { name: "Copy", email: user.email, password: "long-enough-password", group: "member" },
  }), 409, "email_in_use");
  expectStatus(await api("PATCH", `/api/admin/users/${user.id}`, {
    token, body: { email: ownerCredentials().email },
  }), 409, "email_in_use");
  for (const method of ["GET", "PATCH", "DELETE"]) {
    const body = method === "PATCH" ? { name: "Nobody" } : undefined;
    expectStatus(await api(method, `/api/admin/users/${missingId}`, { token, body }), 404, "user_not_found", method);
  }
  expectStatus(await api("DELETE", `/api/admin/users/${await ownerId()}`, { token }), 403, "self_delete");
});

test("a community_admin cannot see or change owner accounts", async () => {
  const admin = await communityAdmin();
  const owner = await ownerId();
  const found = expectStatus(await api("GET", `/api/admin/users?q=${encodeURIComponent(ownerCredentials().email)}`, {
    token: admin.token,
  }), 200);
  assert.deepEqual(found.users, []);
  expectStatus(await api("GET", `/api/admin/users/${owner}`, { token: admin.token }), 404, "user_not_found");
  expectStatus(await api("PATCH", `/api/admin/users/${owner}`, { token: admin.token, body: { name: "x" } }), 403, "forbidden");
  expectStatus(await api("POST", "/api/admin/users", {
    token: admin.token,
    body: { name: "New", email: `${unique()}@example.test`, password: "long-enough-password", group: "owner" },
  }), 403, "forbidden");
  await login(admin.email, admin.password);
});

test("nobody can create their own account: only an invitation or an administrator does", async () => {
  const token = await ownerToken();
  const email = `intruder-${unique()}@example.test`;
  const body = { name: "Intruder", email, password: "long-enough-password", callbackURL: "/account" };
  for (const path of ["/oauth/sign-up/email", "/oauth/sign-up", "/api/auth/sign-up/email", "/api/admin/auth/sign-up/email"]) {
    const response = await fetch(`${process.env.PORTO_TEST_ORIGIN}${path}`, {
      method: "POST", headers: { "content-type": "application/json", origin: process.env.PORTO_TEST_ORIGIN! }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 404, path);
  }
  const found = expectStatus(await api("GET", `/api/admin/users?q=${email}`, { token }), 200);
  assert.deepEqual(found.users, []);
});
