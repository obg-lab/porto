// Single-run local OAuth client. The SDK is loaded from the pinned POC checkout.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { forwardTo, mcpTestConfig } from "./mcp-oauth-local.mjs";

const { issuer, resource, metadataUrl: expectedMetadataUrl, callback, upstream, tls: tlsPaths } = mcpTestConfig(process.env);
const tls = tlsPaths && { cert: readFileSync(tlsPaths.cert), key: readFileSync(tlsPaths.key) };
const scope = "mcp:tools";
const { PORTO_MCP_POC_DIR, PORTO_OIDC_CLIENT_ID, PORTO_OIDC_CLIENT_SECRET } = process.env;
if (!PORTO_MCP_POC_DIR || !PORTO_OIDC_CLIENT_ID || !PORTO_OIDC_CLIENT_SECRET) {
  throw new Error("Set PORTO_MCP_POC_DIR, PORTO_OIDC_CLIENT_ID and PORTO_OIDC_CLIENT_SECRET.");
}
const requirePoc = createRequire(resolve(PORTO_MCP_POC_DIR, "package.json"));
const { Client } = requirePoc("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = requirePoc("@modelcontextprotocol/sdk/client/streamableHttp.js");
const state = randomBytes(24).toString("base64url");
const verifier = randomBytes(48).toString("base64url");

function localFetch(url, init) {
  return fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) });
}

async function discover() {
  const anonymous = await localFetch(resource, {
    method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const challenge = anonymous.headers.get("www-authenticate");
  await anonymous.body?.cancel();
  const metadataUrl = challenge?.match(/resource_metadata="([^"]+)"/i)?.[1];
  if (anonymous.status !== 401 || metadataUrl !== expectedMetadataUrl) {
    throw new Error("Expected the MCP's 401 resource metadata challenge.");
  }
  const metadata = await localFetch(metadataUrl);
  if (!metadata.ok) throw new Error("MCP resource discovery failed.");
  const protectedResource = await metadata.json();
  if (protectedResource.resource !== resource || !protectedResource.authorization_servers?.includes(issuer)
    || !protectedResource.scopes_supported?.includes(scope)) {
    throw new Error("Unexpected MCP resource metadata.");
  }
  const discovery = await localFetch(`${issuer}/.well-known/oauth-authorization-server`);
  if (!discovery.ok) throw new Error("Porto OAuth discovery failed.");
  const server = await discovery.json();
  if (server.issuer !== issuer || server.authorization_endpoint !== `${issuer}/oauth/authorize`
    || server.token_endpoint !== `${issuer}/oauth/token`) {
    throw new Error("Unexpected Porto authorization server metadata.");
  }
  return server;
}

// A deployed Porto only accepts an HTTPS resource, and `azion dev` serves HTTP.
let proxy;
if (new URL(resource).protocol === "https:") {
  proxy = createTlsServer(tls, forwardTo(upstream));
  await new Promise((ready, reject) => {
    proxy.once("error", reject);
    proxy.listen(Number(new URL(resource).port || 443), "localhost", ready);
  });
}
const metadata = await discover().catch((error) => {
  proxy?.close();
  throw error;
});
const authorize = new URL(metadata.authorization_endpoint);
authorize.search = new URLSearchParams({
  client_id: PORTO_OIDC_CLIENT_ID, redirect_uri: callback.href, response_type: "code", resource, scope, state,
  code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
});

async function callTool(code) {
  const exchange = await localFetch(metadata.token_endpoint, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${PORTO_OIDC_CLIENT_ID}:${PORTO_OIDC_CLIENT_SECRET}`).toString("base64")}` },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, redirect_uri: callback.href, code_verifier: verifier, resource,
    }),
  });
  if (!exchange.ok) throw new Error(`Token exchange failed (HTTP ${exchange.status}).`);
  const tokens = await exchange.json();
  if (tokens.token_type?.toLowerCase() !== "bearer" || typeof tokens.access_token !== "string") {
    throw new Error("Porto did not return a Bearer access token.");
  }
  const client = new Client({ name: "porto-local-oauth-test", version: "0.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` }, redirect: "error" },
    }));
    const { tools } = await client.listTools();
    if (!tools.some((tool) => tool.name === "hello_name")) throw new Error("Tool unavailable.");
    const result = await client.callTool({ name: "hello_name", arguments: { name: "Porto" } });
    if (result.isError || !result.content?.some((part) => part.type === "text" && part.text === "Hello, Porto!")) {
      throw new Error("Unexpected tool response.");
    }
  } catch {
    // Do not print SDK diagnostics: they can contain a request or response.
    throw new Error("Authenticated MCP initialize, tools/list or hello_name failed.");
  } finally {
    await client.close();
  }
}

let redeemed = false;
async function handleBrowser(request, response) {
  const url = new URL(request.url ?? "/", callback);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  if (request.method !== "GET") return response.writeHead(405).end();
  if (url.pathname === "/") return response.writeHead(302, { Location: authorize.href }).end();
  if (url.pathname !== callback.pathname) return response.writeHead(404).end();
  const code = url.searchParams.get("code");
  if (redeemed || url.searchParams.get("state") !== state || url.searchParams.get("iss") !== issuer
    || !code || url.searchParams.has("error")) {
    return response.writeHead(400).end("OAuth callback rejected.");
  }
  redeemed = true;
  try {
    await callTool(code);
    console.log("MCP_OAUTH_TEST_OK: Hello, Porto!");
    response.end("MCP_OAUTH_TEST_OK: Hello, Porto!");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "OAuth/MCP test failed.");
    process.exitCode = 1;
    response.writeHead(502).end("OAuth/MCP test failed. Check the terminal.");
  } finally {
    server.close();
    proxy?.close();
  }
}
const server = callback.protocol === "https:" ? createTlsServer(tls, handleBrowser) : createServer(handleBrowser);
server.listen(Number(callback.port), callback.hostname, () => console.log(`Open ${callback.origin}/ to sign in.`));
