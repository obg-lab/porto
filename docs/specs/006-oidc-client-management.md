# Spec 006 — OIDC client management

**Status:** Done; closed on 2026-12-25. Approved on 2026-12-23. Implemented and verified on localhost on 2026-12-23 with integration tests and functional tests over HTTP for every operation and acceptance criterion. Logout delivery to a changed URL is covered only by integration tests. [#4](https://github.com/obg-lab/porto/issues/4) covers Azion and the remote database.

[Spec 002](002-federated-sign-in.md) lets an administrator register a client. This spec covers the rest of its life: find it, change it, replace its secret, stop it, and delete it.

## Scope

- List, read, edit, disable, enable, and delete clients, and replace a client secret.
- Link a client to the [Spec 004](004-member-access.md) resources whose entitlements it can receive.

Out of scope: public or dynamic registration, public clients without a secret, two valid secrets at once, consent screens, and per-client signing keys.

## Authorization

`owner` and `community_admin`, as for registration. Check the current role inside the write transaction.

## REST contract

All paths require the administrative bearer token and return `Cache-Control: no-store`. Errors use the Spec 001 format.

| Method and path | Purpose | Success |
| --- | --- | --- |
| `GET /api/admin/oidc/clients` | List, ordered by name, with `limit` and `cursor` | `200` |
| `POST /api/admin/oidc/clients` | Register. Adds the optional field `accessResourceIds` | `201` |
| `GET /api/admin/oidc/clients/{clientId}` | Read one | `200` |
| `PATCH /api/admin/oidc/clients/{clientId}` | Change at least one editable field | `200` |
| `POST /api/admin/oidc/clients/{clientId}/secret` | Replace the secret | `201` |
| `DELETE /api/admin/oidc/clients/{clientId}` | Delete permanently | `204` |

A client response contains `client_id`, `name`, `enabled`, `redirectUris`, `postLogoutRedirectUris`, `backchannelLogoutUri`, `allowedScopes`, `resources`, `accessResourceIds`, `createdAt`, and `updatedAt`. It never contains the secret or its hash. Reading and editing return `{ "client": … }`; the list returns `{ "clients": […], "nextCursor": … }`. Replacing the secret returns `client_id` and `client_secret`, as registration does.

### Editable fields

| Field | Rule |
| --- | --- |
| `name`, `redirectUris`, `postLogoutRedirectUris` | Same validation as registration. A list replaces the previous list. |
| `backchannelLogoutUri` | Must be HTTPS and in `PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS`. |
| `allowedScopes` | `openid` stays required. Adds `entitlements` to the available values. |
| `accessResourceIds` | Existing resources of type `application`. Requires the `entitlements` scope if not empty. |
| `enabled` | `false` stops the client; `true` allows it again. |

`client_id` and the client's kind cannot change. An MCP client keeps its single OAuth resource and the `mcp:tools` scope; it cannot become a sign-in client, or the reverse. Return `400` for an invalid value and `404 client_not_found` for an unknown client. To remove the `entitlements` scope from a client with linked resources, send `accessResourceIds: []` in the same request.

## Effect on active use

| Change | New sign-ins | Existing access |
| --- | --- | --- |
| Edit URLs or scopes | Use the new values on the next request | Tokens already issued keep their scopes until they expire |
| Remove a linked resource | The claim omits its key | UserInfo omits it immediately. Send back-channel logout to members who were entitled to it |
| Replace the secret | The old secret fails immediately | Sessions and tokens continue |
| Disable | Authorization, token exchange, and UserInfo are rejected | Send back-channel logout for active sessions, then opaque tokens stop working |
| Delete | Same as disabled, permanently | Same as disabled. Tokens and links are removed |

- Replacing a secret has no overlap period. The application cannot exchange codes until it has the new secret, so the interface must say this first.
- Return a new secret only once and never log it. If the response is lost, replace the secret again.
- An MCP access token already issued stays valid for at most 5 minutes after its client is disabled or deleted, because the MCP validates it without calling Porto.
- Disabling revokes the client's opaque tokens and deletes codes it has not exchanged, so enabling it again does not revive them.
- Disabling or deleting makes one attempt per client sign-in, even if that sign-in already received an access-change notice, because the earlier attempt may have failed.
- Commit the change before sending logout notices. A failed notice does not undo it.
- Deleting a client keeps its history. Events still show the client ID.
- Every instance must apply a change on its next request. Do not keep client data in instance memory.

## History

Record `client_registered`, `client_updated`, `client_disabled`, `client_enabled`, `client_secret_replaced`, and `client_deleted` with the actor. For updates, record the names of the changed fields, not their values. An edit that changes nothing, or only reorders a list, records no event. A change to `enabled` records only `client_disabled` or `client_enabled`.

## Acceptance criteria

1. An administrator finds a client, changes its return URL, and signs in with the new URL. The removed URL is rejected without a redirect.
2. After replacing a secret, code exchange fails with the old one and succeeds with the new one. No response or log other than the creation response contains either.
3. Disabling a client blocks authorization, code exchange, and UserInfo, and notifies its active sessions. Enabling it allows sign-in again with the same secret.
4. Deleting a client makes its credentials unusable and leaves its history readable.
5. Unlinking a resource removes its key from the claims for that client only.
6. A `member` or a demoted administrator receives `403` on every operation.

## Tests

- **Unit:** field validation and the rules that depend on the client's kind.
- **Integration:** each row in "Effect on active use", authorization, secret exposure in responses and logs, and a change made through one instance and read through another.
- **End to end:** none of its own. The panel's client journey in [Spec 008](008-admin-panel.md) covers it.
