import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, UnsecuredJWT, type JWTPayload } from "jose";
import { createRelyingParty, verifyIdToken, verifyLogoutToken } from "../scripts/reference-relying-party.mjs";

const issuer = "https://porto.example.test";
const clientId = "forum-client";
const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";
const now = 1_800_000_000;
const currentDate = new Date(now * 1000);
let pair: Awaited<ReturnType<typeof generateKeyPair>>;
let stranger: typeof pair;
let keys: ReturnType<typeof createLocalJWKSet>;
before(async () => {
  pair = await generateKeyPair("RS256");
  stranger = await generateKeyPair("RS256");
  keys = createLocalJWKSet({ keys: [{ ...await exportJWK(pair.publicKey), alg: "RS256" }] });
});
const claims = {
  iss: issuer, aud: clientId, iat: now, exp: now + 120, jti: "token-1", sub: "ana", sid: "session-1",
  events: { [logoutEvent]: {} },
};

function sign(changes: Record<string, unknown> = {}, typ?: string, key = pair.privateKey) {
  const payload = Object.fromEntries(Object.entries({ ...claims, ...changes }).filter(([, value]) => value !== undefined));
  return new SignJWT(payload as JWTPayload).setProtectedHeader({ alg: "RS256", ...(typ ? { typ } : {}) }).sign(key);
}

const verify = (token: string, seen = new Map<string, number>()) =>
  verifyLogoutToken(token, { keys, issuer, clientId, seen, currentDate });

test("a valid logout token is accepted with any permitted typ, subject or session identifier", async () => {
  for (const typ of [undefined, "logout+jwt", "application/logout+jwt", "JWT"]) {
    assert.equal((await verify(await sign({}, typ))).sid, "session-1");
  }
  assert.equal((await verify(await sign({ sub: undefined }))).sid, "session-1");
  assert.equal((await verify(await sign({ sid: undefined }))).sub, "ana");
  assert.equal((await verify(await sign({ aud: ["other", clientId] }))).sub, "ana");
});

const rejected: [string, () => Promise<string> | string][] = [
  ["text that is not a JWT", () => "not-a-token"],
  ["an unsigned token", () => new UnsecuredJWT(claims).encode()],
  ["a signature from an unpublished key", () => sign({}, undefined, stranger.privateKey)],
  ["the typ of another token kind", () => sign({}, "at+jwt")],
  ["another issuer", () => sign({ iss: "https://attacker.example.test" })],
  ["a missing issuer", () => sign({ iss: undefined })],
  ["another audience", () => sign({ aud: "course-client" })],
  ["a missing audience", () => sign({ aud: undefined })],
  ["a missing iat", () => sign({ iat: undefined })],
  ["an iat in the future", () => sign({ iat: now + 600, exp: now + 720 })],
  ["an iat that is too old", () => sign({ iat: now - 3600 })],
  ["a missing exp", () => sign({ exp: undefined })],
  ["an expired token", () => sign({ iat: now - 200, exp: now - 80 })],
  ["a missing jti", () => sign({ jti: undefined })],
  ["a jti that is not a string", () => sign({ jti: 7 })],
  ["a missing events claim", () => sign({ events: undefined })],
  ["events without the logout member", () => sign({ events: { "http://example.test/event": {} } })],
  ["a logout member that is not an object", () => sign({ events: { [logoutEvent]: true } })],
  ["events as an array", () => sign({ events: [logoutEvent] })],
  ["neither sub nor sid", () => sign({ sub: undefined, sid: undefined })],
  ["a sid that is not a string", () => sign({ sid: 1 })],
  ["a sub that is not a string", () => sign({ sub: 1 })],
  ["a nonce", () => sign({ nonce: "from-an-id-token" })],
  ["an empty nonce", () => sign({ nonce: "" })],
];

for (const [name, token] of rejected) {
  test(`a logout token with ${name} is rejected`, async () => {
    const seen = new Map<string, number>();
    await assert.rejects(async () => verify(await token(), seen));
    assert.equal(seen.size, 0);
  });
}

test("a replayed jti is rejected", async () => {
  const seen = new Map<string, number>();
  await verify(await sign(), seen);
  await assert.rejects(async () => verify(await sign({ sid: "session-2" }), seen), /replay/);
});

function logout(token: string, init: RequestInit = {}) {
  return new Request("https://forum.example.test/backchannel-logout", {
    method: "POST", body: new URLSearchParams({ logout_token: token }), ...init,
  });
}

test("the receiver clears only the sessions named by the logout token", async () => {
  const party = createRelyingParty({ issuer, clientId, keys, currentDate });
  const first = party.startSession({ sub: "ana", sid: "session-1" });
  const other = party.startSession({ sub: "ana", sid: "session-2" });
  const response = await party.backchannel(logout(await sign()));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(party.isActive(first), false);
  assert.equal(party.isActive(other), true);
});

test("a logout token without sid clears every session of the subject, and a mismatched sub clears none", async () => {
  const party = createRelyingParty({ issuer, clientId, keys, currentDate });
  const first = party.startSession({ sub: "ana", sid: "session-1" });
  const second = party.startSession({ sub: "ana", sid: "session-2" });
  const bruno = party.startSession({ sub: "bruno", sid: "session-3" });
  assert.equal((await party.backchannel(logout(await sign({ sub: "bruno", jti: "mismatch" })))).status, 204);
  assert.equal(party.isActive(first), true);
  assert.equal((await party.backchannel(logout(await sign({ sid: undefined })))).status, 204);
  assert.deepEqual([first, second, bruno].map((id) => party.isActive(id)), [false, false, true]);
});

test("the receiver answers 400 to an invalid request and keeps the session", async () => {
  const party = createRelyingParty({ issuer, clientId, keys, currentDate });
  const session = party.startSession({ sub: "ana", sid: "session-1" });
  const token = await sign();
  const twice = new URLSearchParams([["logout_token", token], ["logout_token", token]]);
  const requests = [
    logout(await sign({ nonce: "n" })),
    logout(token, { body: new URLSearchParams() }),
    logout(token, { body: twice }),
    logout(token, { body: JSON.stringify({ logout_token: token }), headers: { "content-type": "application/json" } }),
  ];
  for (const request of requests) {
    const response = await party.backchannel(request);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "invalid_request");
  }
  assert.equal((await party.backchannel(new Request("https://forum.example.test/backchannel-logout"))).status, 405);
  assert.equal(party.isActive(session), true);
});

const hour = 60 * 60 * 1000;

function signedIn(entitlements: unknown, checkedAt = 0) {
  const party = createRelyingParty({ issuer, clientId, keys, currentDate });
  const id = party.startSession({ sub: "ana", sid: "session-1", entitlements, accessToken: "access", checkedAt });
  return { party, id };
}
const never = () => Promise.reject(new Error("UserInfo must not be read for a fresh claim."));

test("protected content needs the exact entitlement key in a well-formed claim", async () => {
  const decide = (claim: unknown) => {
    const { party, id } = signedIn(claim);
    return party.access(id, { entitlement: "forum", now: () => 1, readUserInfo: never });
  };
  assert.equal(await decide(["course", "forum"]), "allowed");
  for (const claim of [undefined, null, [], "forum", ["Forum"], ["forum-private"], ["forum", 1], { forum: true }]) {
    assert.equal(await decide(claim), "denied", JSON.stringify(claim));
  }
});

test("a claim at the freshness limit is read again from UserInfo", async () => {
  const { party, id } = signedIn(["forum"]);
  let reads = 0;
  const options = (now: number, entitlements: string[]) => ({
    entitlement: "forum", freshnessMs: 1000, now: () => now,
    readUserInfo: async (accessToken: string) => (reads += 1, assert.equal(accessToken, "access"), { sub: "ana", entitlements }),
  });
  assert.equal(await party.access(id, options(999, [])), "allowed");
  assert.equal(reads, 0);
  assert.equal(await party.access(id, options(1000, ["forum"])), "allowed");
  assert.equal(await party.access(id, options(1999, [])), "allowed", "the new reading restarts the limit");
  assert.equal(await party.access(id, options(2000, [])), "denied");
  assert.equal(reads, 2);
  assert.deepEqual(party.entitlements(id), []);
});

test("the freshness limit cannot exceed 60 minutes", async () => {
  const { party, id } = signedIn(["forum"]);
  const readUserInfo = async () => ({ sub: "ana", entitlements: [] });
  assert.equal(await party.access(id, { entitlement: "forum", freshnessMs: 2 * hour, now: () => hour, readUserInfo }), "denied");
});

test("a stale claim that cannot be read again for the same subject ends the session", async () => {
  for (const readUserInfo of [
    () => Promise.reject(new Error("expired")), async () => ({ sub: "bruno", entitlements: ["forum"] }),
  ]) {
    const { party, id } = signedIn(["forum"]);
    assert.equal(await party.access(id, { entitlement: "forum", now: () => hour, readUserInfo }), "signed_out");
    assert.equal(party.isActive(id), false);
    assert.equal(await party.access(id, { entitlement: "forum", now: () => 0, readUserInfo: never }), "signed_out");
  }
});

test("the ID token is validated before its claims are used", async () => {
  const idToken = (changes: Record<string, unknown> = {}, key = pair.privateKey) => sign({ nonce: "n", ...changes }, undefined, key);
  const check = async (token: Promise<string>) => verifyIdToken(await token, { keys, issuer, clientId, nonce: "n", currentDate });
  assert.equal((await check(idToken())).sid, "session-1");
  for (const token of [
    idToken({ nonce: "other" }), idToken({ aud: "course-client" }), idToken({ iss: "https://attacker.example.test" }),
    idToken({ exp: now - 60 }), idToken({ sid: undefined }), idToken({ sub: undefined }), idToken({}, stranger.privateKey),
  ]) await assert.rejects(check(token));
});
