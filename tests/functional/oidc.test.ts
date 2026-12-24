import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeProtectedHeader } from "jose";
import {
  api, browser, createUser, exchange, expectStatus, memberToken, origin, ownerToken, redirectUri,
  registerClient, userInfo, verify,
} from "./support";

const registration = {
  name: "Forum", redirectUris: [redirectUri], allowedScopes: ["openid"],
  backchannelLogoutUri: "https://app.example.test/logout",
};

test("POST /api/admin/oidc/clients registers a confidential client and rejects other callers and input", async () => {
  const token = await ownerToken();
  const path = "/api/admin/oidc/clients";
  const body = expectStatus(await api("POST", path, { token, body: registration }), 201);
  assert.equal(typeof body.client_id, "string");
  assert.equal(typeof body.client_secret, "string");

  for (const invalid of [
    { ...registration, redirectUris: [] },
    // Not addresses at all: a mistake in the request, not a server error.
    { ...registration, redirectUris: ["abc"] },
    { ...registration, postLogoutRedirectUris: ["abc"] },
    { ...registration, backchannelLogoutUri: "abc" },
    { ...registration, allowedScopes: ["profile"] },
    { ...registration, backchannelLogoutUri: "https://not-allowed.example.test/logout" },
    { ...registration, unknown: true },
  ]) {
    expectStatus(await api("POST", path, { token, body: invalid }), 400, "invalid_input");
  }
  expectStatus(await api("POST", path, { body: registration }), 401, "unauthorized");
  expectStatus(await api("POST", path, { token: await memberToken(), body: registration }), 403, "forbidden");
});

test("discovery and JWKS describe the provider", async () => {
  const metadata = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
  assert.equal(metadata.issuer, origin);
  assert.equal(metadata.authorization_endpoint, `${origin}/oauth/authorize`);
  assert.equal(metadata.token_endpoint, `${origin}/oauth/token`);
  assert.equal(metadata.userinfo_endpoint, `${origin}/oauth/userinfo`);
  assert.ok(metadata.code_challenge_methods_supported.includes("S256"));
  const oauth = await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json();
  assert.equal(oauth.issuer, origin);
  const { keys } = await (await fetch(metadata.jwks_uri)).json();
  assert.ok(keys.every((key: Record<string, unknown>) => key.kty === "RSA" && !("d" in key)));
});

test("an account signs in with the Authorization Code flow and PKCE over HTTP", async () => {
  const account = await createUser("member");
  const client = await registerClient({ allowedScopes: ["openid", "profile", "email"] });
  const session = browser(account);
  const authorization = await session.authorize(client, { scope: "openid profile email" });
  assert.ok(authorization.prompted, "the sign-in form was shown");
  assert.equal(authorization.issuer, origin);
  const { status, body } = await exchange(client, authorization.code!, authorization.verifier);
  assert.equal(status, 200, body.error);
  const claims = await verify(body.id_token, client.id);
  assert.equal(claims.sub, account.id);
  assert.equal(claims.nonce, authorization.nonce);
  assert.equal(decodeProtectedHeader(body.id_token).alg, "RS256");
  assert.ok(!("entitlements" in claims), "entitlements were neither allowed nor requested");
  const info = await userInfo(body.access_token);
  assert.equal(info.sub, account.id);
  assert.equal(info.email, account.email);
  assert.ok(!("entitlements" in info));

  const again = await exchange(client, authorization.code!, authorization.verifier);
  assert.ok(again.status >= 400 && !again.body.id_token, "a code works once");
  assert.ok(!(await session.authorize(client)).prompted, "the Porto session is reused");
});
