import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { authConfig, databaseConfig, logoutUrls, mcpOAuthConfig, seedCredentials } from "../src/identity/env";

test("Porto reads its documented configuration from PORTO_ variables", (t) => {
  const config = {
    PORTO_DATABASE_URL: "file:porto-test.db",
    PORTO_DATABASE_AUTH_TOKEN: "test-database-token",
    PORTO_BETTER_AUTH_URL: "https://porto.example.test/",
    PORTO_BETTER_AUTH_SECRET: "a".repeat(64),
    PORTO_ADMIN_JWT_TTL_SECONDS: "600",
    PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS: "https://app.example.test/logout",
    PORTO_OAUTH_MCP_RESOURCE_URL: "https://mcp.example.test/mcp",
    PORTO_OAUTH_MCP_ACCOUNT_IDS: "member-one, member-two",
    PORTO_OWNER_NAME: "Test Owner",
    PORTO_OWNER_EMAIL: "owner@example.test",
    PORTO_OWNER_PASSWORD: "test-owner-password",
  };
  const examples = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  const names = [...examples.matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]);
  for (const [name, value] of Object.entries(config)) {
    assert.ok(names.includes(name), `${name} must be documented`);
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  assert.ok(names.every((name) => name.startsWith("PORTO_")));
  assert.deepEqual(databaseConfig(), { url: config.PORTO_DATABASE_URL, authToken: config.PORTO_DATABASE_AUTH_TOKEN });
  assert.deepEqual(authConfig(), { baseURL: "https://porto.example.test", secret: config.PORTO_BETTER_AUTH_SECRET, ttl: 600 });
  assert.deepEqual(logoutUrls(), [config.PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS]);
  assert.deepEqual(mcpOAuthConfig(), { resource: config.PORTO_OAUTH_MCP_RESOURCE_URL, accountIds: ["member-one", "member-two"] });
  assert.deepEqual(seedCredentials(), { name: config.PORTO_OWNER_NAME, email: config.PORTO_OWNER_EMAIL, password: config.PORTO_OWNER_PASSWORD });

  delete process.env.PORTO_DATABASE_URL;
  assert.throws(databaseConfig, /Missing or invalid PORTO_DATABASE_URL/);
});
