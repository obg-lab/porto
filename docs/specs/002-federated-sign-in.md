# Spec 002 — Federated sign-in and authentication history

**Status:** Done; closed on 2026-12-25. Tested against local libSQL and remote Turso, including sign-in through the Azion local development runtime with compatible test clients. On 2026-12-23, browser sign-in, ID token validation, session reuse, single-use codes, and sign-out also passed on the deployed Azion function with one client. Back-channel logout passed locally, on `next dev` and `azion dev`, with an HTTPS test receiver. [#4](https://github.com/obg-lab/porto/issues/4) covers UserInfo and back-channel delivery from the deployed function. Discourse comes after the MVP.

## Scope

Porto acts as an OpenID Connect (OIDC) provider on top of OAuth 2.0. Existing `member`, `community_admin`, and `owner` accounts use the same credentials and browser session to sign in to registered applications. Connected applications never receive the user's password.

Sign-in proves identity. It does not grant administrative permissions or access to protected content. The [Spec 001 administrative API](001-admin-api.md) keeps its existing authorization rules and separate bearer tokens. OIDC tokens cannot be used as administrative API credentials. Public account registration, entitlement management, and OAuth authorization for third-party APIs are outside this increment.

[Spec 003](003-mcp-oauth.md) separately defines resource-bound OAuth access tokens for an explicit MCP integration. Ordinary OIDC clients remain on the contract below.

## OIDC flow

1. A registered application sends the user to Porto. Porto validates the client and return URL before redirecting anywhere.
2. If the browser has no valid Porto session, the user signs in with their existing account. Otherwise, Porto reuses the session without asking for credentials again.
3. Porto returns a short-lived authorization code to the registered return URL. The client exchanges it using the Authorization Code Flow with PKCE (`S256`). Code redemption is atomic: exactly one valid exchange can succeed.
4. The client validates the ID token and identifies the account by issuer and `sub`. The subject stays stable if the account's email changes. Porto releases only claims allowed by the client's scopes and does not include administrative groups or entitlements by default.

| Endpoint | Purpose |
| --- | --- |
| `/.well-known/openid-configuration` | Provider discovery |
| `/oauth/jwks` | Public signing keys; discover the URI rather than hardcoding it |
| `/oauth/authorize` | Start sign-in or reuse an existing session |
| `/oauth/token` | Exchange a code for tokens |
| `/oauth/userinfo` | Return claims permitted by the access token |
| `/oauth/oauth2/end-session` | Start RP-initiated logout |
| `POST /oauth/sign-out` | End the current Porto session from the same origin |

Use an established OIDC provider implementation after validating it in the target runtime. Sessions and signing keys must survive instance replacement. Keep private responses out of shared caches. See the [OIDC architecture contract](../architecture.md#oidc-contract-to-validate).

## Client registration API

`POST /api/admin/oidc/clients` uses Spec 001 administrative bearer authentication. The initial client type is a confidential web application with a backend that can store a secret.

| Item | Contract |
| --- | --- |
| Request | `name`, `redirectUris`, `allowedScopes`, and `backchannelLogoutUri`. Optional: `postLogoutRedirectUris` and `accessResourceIds`. |
| Success | `201 Created` with `client_id` and `client_secret`. Return the secret only at creation and do not cache the response. |
| Authorization | `owner` and `community_admin`. Members with a still-valid admin token after demotion receive `403`; missing or invalid administrative credentials receive `401`. |
| Validation | Require at least one return URL and allow only `openid` (required), `email`, `profile`, and `entitlements`. `accessResourceIds` links existing `application` resources and requires the `entitlements` scope; see [Spec 004](004-member-access.md#what-connected-applications-receive). The authorization request's return URL must exactly match a registered URL. The back-channel URL must be HTTPS and match the operator's `PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS` allowlist. |

This is administrative registration, not public dynamic client registration. [Spec 006](006-oidc-client-management.md) covers changing and removing clients. See the [OpenAPI contract](../openapi.json).

## Authentication history

Persist authentication outcomes in an `auth_events` table. [Spec 007](007-authentication-history.md) covers reading it. The history distinguishes:

- **Porto sign-in:** an attempt to create a browser SSO session with credentials.
- **Federated sign-in:** a completed OIDC code exchange for a client, including when the user reused an existing Porto session. This records what Porto completed, not whether the client admitted the user.
- **Administrative API sign-in:** a credential-based sign-in attempt through the existing Spec 001 endpoint.
- **Porto sign-out:** termination of an active browser SSO session.
- **Client sign-out:** the result of delivering a back-channel logout request to a client that signed in using that session. An interrupted request can leave a `pending` outcome.

Each event records a UTC timestamp, event type, outcome, source (`sso` or `admin_api`), account ID when known, and client ID when applicable. Record failed credential attempts without storing a submitted email for an unknown account. Never store passwords, client secrets, session cookies, authorization codes, or tokens in the history. Do not confirm a successful login or logout until its audit record is durable.

Signing out invalidates the current browser's SSO session and sends a signed OIDC Back-Channel Logout token to each participating client. Clients must associate their local session with the ID token's `sid`, validate logout tokens, clear the corresponding session, and acknowledge with `200` or `204`. Porto records each acknowledgment separately from timeouts and other failures; a failed delivery does not restore the Porto session. There is one delivery attempt per client. Logout does not revoke administrative bearer tokens, affect other devices, or observe sign-outs that happen only inside a client.

## Acceptance criteria

- A `member`, `community_admin`, and `owner` can each sign in to two registered applications with one credential prompt. A `member` still cannot access the administrative API.
- An independent OIDC client can discover Porto and validate its ID token. Validate with a real integration that supports back-channel logout.
- Porto rejects an unregistered return URL without redirecting to it. Only one valid redemption succeeds when requests concurrently exchange the same code.
- Client registration enforces the approved role policy, and the secret is returned only at creation.
- One Porto sign-in, two successful client exchanges, one Porto sign-out, and two back-channel deliveries produce six distinct audit events. Failed credential attempts and administrative sign-ins also produce records without exposing credentials or tokens.
- After Porto sign-out, the previous SSO session cannot be reused.

## Deployment and integration validation

- The legacy `/oauth/jwks.json` alias still works when requests reach Porto directly. Azion's local OpenNext runtime can intercept `.json` paths before Porto, so use the advertised `/oauth/jwks` URI.

- Apply the migration with `pnpm db:migrate`. Use a stable HTTPS issuer in production. Permit back-channel delivery only to endpoints the operator trusts and restrict network egress to those destinations. Do not forward or log authorization URLs, session cookies, credentials, or logout token bodies.
- Azion exposes only part of `node:crypto`, and some functions throw even in local development. Password hashing and verification therefore use `@noble/hashes` scrypt with Better Auth's original parameters, and client-secret comparison uses a local constant-time byte comparison. Existing hashes in Better Auth's `salt:hash` format remain valid.
- Discourse's native OIDC plugin can initiate logout but [does not provide a back-channel receiver](https://meta.discourse.org/t/support-oidc-backchannel-logout/416085). A compatible integration or adapter is required to terminate Discourse sessions when Porto or another client initiates logout.
