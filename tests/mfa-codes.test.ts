import assert from "node:assert/strict";
import { test } from "node:test";
import { base32Decode, base32Encode, hotp, matchingStep, otpauthUri, totp } from "../src/mfa/totp";
import { createSecrets, newRecoveryCodes } from "../src/mfa/secrets";
import { returnPath } from "../src/identity/return-path";

const rfcSecret = new TextEncoder().encode("12345678901234567890");

test("TOTP matches the SHA-1 vectors of RFC 6238", async () => {
  const vectors = [
    [59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"],
    [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"],
  ] as const;
  for (const [seconds, expected] of vectors) {
    assert.equal(await hotp(rfcSecret, Math.floor(seconds / 30), 8), expected);
    assert.equal(await totp(rfcSecret, seconds * 1000), expected.slice(2), "six digits");
  }
});

test("a code is accepted one step either side of now and never at or before the last used step", async () => {
  const now = 1_111_111_111_000;
  const step = Math.floor(now / 30_000);
  const code = (offset: number) => totp(rfcSecret, now + offset * 30_000);
  for (const offset of [-1, 0, 1]) assert.equal(await matchingStep(rfcSecret, await code(offset), now, 0), step + offset);
  for (const offset of [-2, 2]) assert.equal(await matchingStep(rfcSecret, await code(offset), now, 0), undefined);
  assert.equal(await matchingStep(rfcSecret, await code(0), now, step), undefined, "used");
  assert.equal(await matchingStep(rfcSecret, await code(-1), now, step), undefined, "older than the used one");
  assert.equal(await matchingStep(rfcSecret, await code(1), now, step), step + 1);
  for (const malformed of ["", "1234567", "12345", "abcdef", ` ${await code(0)}0`]) {
    assert.equal(await matchingStep(rfcSecret, malformed, now, 0), undefined);
  }
});

test("base32 and the otpauth URI carry the secret for authenticator apps", () => {
  assert.equal(base32Encode(new TextEncoder().encode("foobar")), "MZXW6YTBOI");
  assert.deepEqual(base32Decode("MZXW6YTBOI"), new TextEncoder().encode("foobar"));
  const uri = new URL(otpauthUri("JBSWY3DPEHPK3PXP", "ana@example.test", "Casa do Código"));
  assert.equal(uri.protocol, "otpauth:");
  assert.equal(uri.host, "totp");
  assert.equal(decodeURIComponent(uri.pathname), "/Casa do Código:ana@example.test");
  assert.deepEqual(Object.fromEntries(uri.searchParams), {
    secret: "JBSWY3DPEHPK3PXP", issuer: "Casa do Código", algorithm: "SHA1", digits: "6", period: "30",
  });
});

test("secrets are encrypted per account and recovery codes are keyed hashes", async () => {
  const secrets = createSecrets("a".repeat(64));
  const plain = crypto.getRandomValues(new Uint8Array(20));
  const sealed = await secrets.seal("ana", plain);
  assert.deepEqual(await secrets.open("ana", sealed), plain);
  assert.notEqual(await secrets.seal("ana", plain), sealed, "a new IV each time");
  assert.ok(!sealed.includes(base32Encode(plain)));
  await assert.rejects(secrets.open("bia", sealed), "bound to the account");
  await assert.rejects(createSecrets("b".repeat(64)).open("ana", sealed), "needs the server secret");

  const codes = newRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) assert.match(code, /^[a-z2-7]{5}-[a-z2-7]{5}$/);
  const hash = await secrets.hashRecoveryCode("ana", codes[0]);
  assert.ok(!hash.includes(codes[0]));
  assert.equal(await secrets.hashRecoveryCode("ana", ` ${codes[0].toUpperCase().replace("-", "")} `), hash,
    "case, spaces and the dash do not matter");
  assert.notEqual(await secrets.hashRecoveryCode("bia", codes[0]), hash);
  assert.notEqual(await createSecrets("b".repeat(64)).hashRecoveryCode("ana", codes[0]), hash);
});

test("direct sign-in returns only to /admin, /account and their subpaths", () => {
  for (const allowed of [
    "/admin", "/account", "/admin/", "/admin/members", "/account/security",
    "/admin/members/4f1c2b9e-1111-4222-8333-abcdefabcdef", "/admin/members?q=Ana%20Lima&group=member",
    "/admin?next=//evil.example.test",
  ]) assert.equal(returnPath(allowed), allowed, allowed);
  for (const rejected of [
    "", "/", "//evil.example.test", "///evil.example.test", "/\\evil.example.test", "\\/evil.example.test",
    "https://evil.example.test/admin", "//evil.example.test/admin", "javascript:alert(1)", "admin", " /admin", "/admin ",
    "/administrator", "/accounts", "/Admin", "/api/admin/users", "/sso/sign-in",
    "/admin/../x", "/admin/..", "/admin/./x", "/admin//evil.example.test", "/admin/%2e%2e/x", "/admin/%2E%2E%2Fx",
    "/%2F%2Fevil.example.test", "%2Fadmin", "/admin%2F..%2Fx", "/admin/%5Cevil", "/admin\\..\\x", "/admin#fragment",
    "/admin\n", "/admin\r\nLocation: https://evil.example.test", "/admin\t", "/admin\u0000", "/admin?q=\n", "/admin?q=a b",
    "/\t/evil.example.test", "/admin/é", "/admin\u2028", "/admin;jsessionid=1", `/admin/${"a".repeat(3000)}`,
    undefined, null, 7, ["/admin"],
  ]) assert.equal(returnPath(rejected), undefined, JSON.stringify(rejected));
});
