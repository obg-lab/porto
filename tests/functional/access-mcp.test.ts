// Spec 004, MCP: a token only for an account entitled to the `api` resource. The only file that creates it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  api, browser, createGrant, createUser, deleteGrant, exchange, expectStatus, ownerCredentials, ownerId, ownerToken,
  registerClient, resourceInput, setting, verify, type Browser, type Client,
} from "./support";

const resource = setting("PORTO_TEST_MCP_RESOURCE_URL");

async function mcpToken(session: Browser, client: Client) {
  const authorization = await session.authorize(client, { scope: "mcp:tools", resource });
  assert.equal(authorization.error, null, "authorization succeeds; the check is at token exchange");
  return exchange(client, authorization.code!, authorization.verifier, { resource });
}

function assertDenied({ status, body }: Awaited<ReturnType<typeof exchange>>, who: string) {
  assert.ok(!body.access_token, `${who}: no token may be issued`);
  assert.equal(body.error, "access_denied", `${who}: error`);
  assert.ok(status === 400 || status === 403, `${who}: status ${status}`);
}

test("the MCP resource is one api resource, and tokens follow its grants", async () => {
  const token = await ownerToken();
  const input = resourceInput({ type: "api", audience: resource });
  const created = expectStatus(await api("POST", "/api/admin/resources", { token, body: input }), 201).resource;
  assert.equal(created.audience, resource);
  expectStatus(await api("POST", "/api/admin/resources", { token, body: resourceInput({ type: "api", audience: resource }) }), 409, "audience_in_use");
  expectStatus(await api("POST", "/api/admin/oidc/clients", {
    token,
    body: {
      name: "Linked API", redirectUris: ["https://app.example.test/callback"], allowedScopes: ["openid", "entitlements"],
      backchannelLogoutUri: "https://app.example.test/logout", accessResourceIds: [created.id],
    },
  }), 400, "invalid_input", "only application resources can be linked to a client");

  const client = await registerClient({ allowedScopes: ["mcp:tools"], resources: [resource] });
  const owner = browser(ownerCredentials());
  // The harness lists the owner in the replaced PORTO_OAUTH_MCP_ACCOUNT_IDS, which must no longer count.
  assertDenied(await mcpToken(owner, client), "an owner without a grant");

  const account = await createUser();
  const member = browser(account);
  assertDenied(await mcpToken(member, client), "a member without a grant");
  const grant = await createGrant(created.id, { userId: account.id });
  const issued = await mcpToken(member, client);
  assert.equal(issued.status, 200, issued.body.error);
  const claims = await verify(issued.body.access_token, resource);
  assert.deepEqual([claims.sub, claims.scope, claims.aud, claims.client_id], [account.id, "mcp:tools", resource, client.id]);
  assert.ok(claims.exp! - claims.iat! <= 300);
  assert.ok(!issued.body.id_token);

  await deleteGrant(grant.id);
  assertDenied(await mcpToken(member, client), "after revocation");

  await createGrant(created.id, { userId: await ownerId() });
  assert.equal((await mcpToken(owner, client)).status, 200);
});

test("Porto warns that PORTO_OAUTH_MCP_ACCOUNT_IDS is ignored", async () => {
  await fetch(`${setting("PORTO_TEST_ORIGIN")}/oauth/jwks`);
  const lines = (await readFile(setting("PORTO_TEST_LOG_FILE"), "utf8")).split("\n");
  assert.ok(lines.some((line) => line.includes("PORTO_OAUTH_MCP_ACCOUNT_IDS") && /warn/i.test(line)));
});
