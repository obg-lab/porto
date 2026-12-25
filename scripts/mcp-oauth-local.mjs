import { request } from "node:http";

const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

function urlFrom(env, name, fallback, accepts) {
  const url = URL.parse(env[name]?.trim() || fallback);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.search || url.hash || !accepts(url)) {
    throw new Error(`Invalid ${name}. See docs/specs/003-mcp-oauth.md.`);
  }
  return url;
}

// Settings for scripts/test-mcp-oauth.mjs. The MCP and callback always run on this machine;
// the issuer can be a deployed Porto, which accepts only HTTPS resource and callback URLs.
export function mcpTestConfig(env) {
  const local = (url) => loopback.has(url.hostname);
  const issuer = urlFrom(env, "PORTO_MCP_TEST_ISSUER", "http://localhost:3000",
    (url) => url.pathname === "/" && (url.protocol === "https:" || local(url)));
  const resource = urlFrom(env, "PORTO_MCP_TEST_RESOURCE_URL", "http://localhost:3333/mcp", local);
  const callback = urlFrom(env, "PORTO_MCP_TEST_CALLBACK_URL", "http://127.0.0.1:4100/callback", local);
  const upstream = urlFrom(env, "PORTO_MCP_TEST_UPSTREAM_URL", "http://localhost:3333",
    (url) => url.protocol === "http:" && local(url));
  const cert = env.PORTO_MCP_TEST_TLS_CERT;
  const key = env.PORTO_MCP_TEST_TLS_KEY;
  if ([resource, callback].some((url) => url.protocol === "https:") && !(cert && key)) {
    throw new Error("HTTPS on this machine requires PORTO_MCP_TEST_TLS_CERT and PORTO_MCP_TEST_TLS_KEY.");
  }
  return {
    issuer: issuer.origin,
    resource: resource.href,
    metadataUrl: `${resource.origin}/.well-known/oauth-protected-resource${resource.pathname}`,
    callback,
    upstream,
    tls: cert && key ? { cert, key } : undefined,
  };
}

// Request listener that puts HTTPS in front of the MCP's local HTTP server.
export function forwardTo(upstream) {
  return (incoming, response) => {
    const outgoing = request({
      hostname: upstream.hostname.replace(/^\[|\]$/g, ""), port: upstream.port || 80,
      method: incoming.method, path: incoming.url, headers: incoming.headers,
    }, (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    });
    outgoing.on("error", () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end("The local MCP is not reachable.");
    });
    incoming.pipe(outgoing);
  };
}
