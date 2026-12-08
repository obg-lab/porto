import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import { test } from "node:test";
import { constantTimeEqual, hashPassword, verifyPassword } from "../src/identity/password";

const parameters = { N: 16384, r: 16, p: 1, maxmem: 67108864 };

test("password hashes verify in pure JavaScript and remain compatible with Better Auth's Node format", async () => {
  const password = "correct horse battery staple";
  const hash = await hashPassword(password);
  assert.match(hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.equal(await verifyPassword({ hash, password }), true);
  assert.equal(await verifyPassword({ hash, password: "wrong password" }), false);

  // Better Auth hashed existing installations with node:crypto using the same salt:hash format.
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password.normalize("NFKC"), salt, 64, parameters).toString("hex");
  assert.equal(await verifyPassword({ hash: `${salt}:${derived}`, password }), true);
});

test("each password hash uses a fresh salt", async () => {
  const first = await hashPassword("same password");
  const second = await hashPassword("same password");
  assert.notEqual(first, second);
});

test("malformed password hashes are rejected instead of being treated as a mismatch", async () => {
  await assert.rejects(() => verifyPassword({ hash: "", password: "password" }), /Invalid password hash/);
  await assert.rejects(() => verifyPassword({ hash: "missing-digest", password: "password" }), /Invalid password hash/);
});

test("constant-time comparison does not accept different byte lengths or contents", () => {
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2])), false);
});
