import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { forwardTo, mcpTestConfig } from "../scripts/mcp-oauth-local.mjs";

const listen = (server: Server) => new Promise<number>((resolve) => {
  server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
});

test("the MCP test client keeps the all-local HTTP setup by default", () => {
  const config = mcpTestConfig({});
  assert.equal(config.issuer, "http://localhost:3000");
  assert.equal(config.resource, "http://localhost:3333/mcp");
  assert.equal(config.metadataUrl, "http://localhost:3333/.well-known/oauth-protected-resource/mcp");
  assert.equal(config.callback.href, "http://127.0.0.1:4100/callback");
  assert.equal(config.tls, undefined);
});

const deployed = {
  PORTO_MCP_TEST_ISSUER: "https://porto.example.com",
  PORTO_MCP_TEST_RESOURCE_URL: "https://localhost:4444/mcp",
  PORTO_MCP_TEST_CALLBACK_URL: "https://localhost:4100/callback",
  PORTO_MCP_TEST_TLS_CERT: "/tmp/cert.pem",
  PORTO_MCP_TEST_TLS_KEY: "/tmp/key.pem",
};

test("the MCP test client can use a deployed issuer with a local HTTPS resource", () => {
  const config = mcpTestConfig(deployed);
  assert.equal(config.issuer, "https://porto.example.com");
  assert.equal(config.metadataUrl, "https://localhost:4444/.well-known/oauth-protected-resource/mcp");
  assert.deepEqual(config.tls, { cert: "/tmp/cert.pem", key: "/tmp/key.pem" });
  assert.equal(config.upstream.href, "http://localhost:3333/");
});

test("the MCP test client rejects unusable settings", () => {
  assert.throws(() => mcpTestConfig({ ...deployed, PORTO_MCP_TEST_TLS_KEY: "" }), /PORTO_MCP_TEST_TLS_CERT/);
  assert.throws(() => mcpTestConfig({ ...deployed, PORTO_MCP_TEST_ISSUER: "http://porto.example.com" }), /PORTO_MCP_TEST_ISSUER/);
  assert.throws(() => mcpTestConfig({ ...deployed, PORTO_MCP_TEST_CALLBACK_URL: "https://app.example.com/callback" }), /PORTO_MCP_TEST_CALLBACK_URL/);
  assert.throws(() => mcpTestConfig({ ...deployed, PORTO_MCP_TEST_RESOURCE_URL: "https://mcp.example.com/mcp" }), /PORTO_MCP_TEST_RESOURCE_URL/);
});

test("the local proxy preserves the method, path, body, status and challenge", async () => {
  const upstream = createServer(async (incoming, response) => {
    let body = "";
    for await (const chunk of incoming) body += chunk;
    response.writeHead(401, { "www-authenticate": "Bearer test" });
    response.end(`${incoming.method} ${incoming.url} ${incoming.headers.authorization} ${body}`);
  });
  const proxy = createServer(forwardTo(new URL(`http://127.0.0.1:${await listen(upstream)}`)));
  const port = await listen(proxy);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/mcp?a=1`, {
      method: "POST", headers: { authorization: "Bearer example" }, body: "payload",
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), "Bearer test");
    assert.equal(await response.text(), "POST /mcp?a=1 Bearer example payload");
  } finally {
    proxy.close();
    upstream.close();
  }
});

test("the local proxy never forwards to a host named in the request target", async () => {
  const upstream = createServer((incoming, response) => response.end(incoming.url));
  const proxy = createServer(forwardTo(new URL(`http://127.0.0.1:${await listen(upstream)}`)));
  const port = await listen(proxy);
  try {
    const body = await new Promise<string>((resolve, reject) => {
      request({ host: "127.0.0.1", port, path: "//other.example/mcp" }, async (response) => {
        let text = "";
        for await (const chunk of response) text += chunk;
        resolve(text);
      }).on("error", reject).end();
    });
    assert.equal(body, "//other.example/mcp");
  } finally {
    proxy.close();
    upstream.close();
  }
});
