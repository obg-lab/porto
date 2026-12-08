# Spec 003 — OAuth authorization for an MCP resource

Porto acts as the OAuth authorization server; [fastmcp-oauth](https://github.com/egermano/fastmcp-oauth) is the resource server; a separately registered confidential client handles the browser callback. The POC grants one scope (`mcp:tools`) for one configured resource. General entitlements, public registration, dynamic client registration, refresh tokens, and immediate revocation of stateless JWTs are out of scope.

**Status:** Verified end to end on localhost with Porto in Node development mode and, separately, with both Porto and FastMCP Edge on `azion dev`. The Azion run used a local libSQL HTTP server, loopback HTTPS for the MCP endpoint and callback, and a clean Chromium session. Both discovery documents advertised `/oauth/jwks`, the MCP validated the access token using those keys, and the authenticated tool returned `Hello, Porto!`. Production deployment and real back-channel logout delivery have not been verified.

## Contract

- Configure the exact resource URL with `PORTO_OAUTH_MCP_RESOURCE_URL` and explicitly permit account IDs in `PORTO_OAUTH_MCP_ACCOUNT_IDS`. No administrative role confers resource access. Access is denied when the list is empty. Setting changes take effect after restart; previously issued tokens may remain valid until expiry.
- Register a confidential client through the [administrative API](../openapi.json) with `resources: [configuredUrl]` and `allowedScopes: ["mcp:tools"]`. Porto persists the client-resource link. Existing OIDC clients get no resource grant. The existing exact redirect and HTTPS back-channel allowlist rules still apply.
- Discover the issuer at `/.well-known/oauth-authorization-server`. Use `authorization_code`, PKCE `S256`, and `client_secret_basic`. The MCP client sends the exact `resource` in both requests per RFC 8707 and validates `state` and `iss` in the callback. The resource is bound to the single-use authorization code. If the token request omits `resource`, issuance retains the code's bound resource; omission cannot widen its audience. An OIDC-only code cannot acquire an MCP audience.
- Porto issues a Bearer access token signed with the `RS256` JWKS key, `typ: at+jwt`, exactly one `aud` (the MCP URL), and `iss`, `sub`, `client_id`, `scope`, `iat`, `exp`, and `jti`. Lifetime is at most five minutes. The MCP flow does not request `openid` or issue an ID token. Ordinary OIDC is unchanged; the administrative API does not accept the MCP token.
- MCP discovery starts with `401` and `WWW-Authenticate: Bearer resource_metadata=…`. The resource metadata identifies Porto as the authorization server. The MCP independently validates JWT signature, issuer, audience, expiration, client ID when configured, and required scope. It must reject a token for another resource or an ID token and must deny a token without the required scope.

## Run the local test

Use a disposable local libSQL database with Porto in `pnpm dev` mode. Do not use the mock IdP. Configure the standard Porto settings from [`.env.example`](../../.env.example), with `PORTO_BETTER_AUTH_URL=http://localhost:3000` and a fresh `PORTO_DATABASE_URL=file:porto-mcp-test.db`. Run `pnpm db:migrate` and `pnpm db:seed`. Set the following before starting or restarting Porto (`pnpm dev --port 3000`):

```dotenv
PORTO_OAUTH_MCP_RESOURCE_URL=http://localhost:3333/mcp
PORTO_OAUTH_MCP_ACCOUNT_IDS=<test-account-id>
PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS=https://localhost:4443/backchannel-logout
```

Use the Bruno **List users** request to get the stable account ID. Register a new client through **Register OIDC client**, using the following body. The logout URL is a local placeholder for the login-only walkthrough; it does not verify logout delivery. For a logout run, configure a real HTTPS receiver instead.

```json
{
  "name": "Local MCP OAuth test",
  "redirectUris": ["http://127.0.0.1:4100/callback"],
  "allowedScopes": ["mcp:tools"],
  "resources": ["http://localhost:3333/mcp"],
  "backchannelLogoutUri": "https://localhost:4443/backchannel-logout"
}
```

Use FastMCP POC revision [`ffb73f5fd88998a958524d97301e87f8aaac05d2`](https://github.com/egermano/fastmcp-oauth/tree/ffb73f5fd88998a958524d97301e87f8aaac05d2). In that checkout, run `pnpm install --frozen-lockfile` and start `azion dev` with:

```dotenv
OIDC_ISSUER=http://localhost:3000
MCP_RESOURCE_URL=http://localhost:3333/mcp
OIDC_REQUIRED_SCOPES=mcp:tools
OIDC_ALGORITHMS=RS256
OIDC_ALLOWED_CLIENT_IDS=<registered-client-id>
```

In Porto, start [`scripts/test-mcp-oauth.mjs`](../../scripts/test-mcp-oauth.mjs) with `PORTO_MCP_POC_DIR` set to the absolute path of that checkout and `PORTO_OIDC_CLIENT_ID` and `PORTO_OIDC_CLIENT_SECRET` from registration. Load the values from a private, untracked environment file:

```sh
node --env-file=/path/to/private-client.env scripts/test-mcp-oauth.mjs
```

Open `http://127.0.0.1:4100/` in a clean browser and sign in with the allowed Porto account. Success requires the browser and terminal to show `MCP_OAUTH_TEST_OK: Hello, Porto!`. The client checks resource discovery, completes the code exchange, and uses the MCP SDK for `initialize`, `tools/list`, and `hello_name`; no access token is pasted or printed.
