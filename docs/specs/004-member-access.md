# Spec 004 — Member access

**Status:** Done; closed on 2026-12-25. Approved on 2026-12-23. Implemented and accepted on localhost on 2026-12-23: integration tests, functional tests over HTTP (`pnpm test:functional`), and end-to-end tests in Chromium (`pnpm test:e2e`) cover every acceptance criterion. The end-to-end run uses a reference OIDC client and the FastMCP POC on `azion dev`. [#4](https://github.com/obg-lab/porto/issues/4) covers Azion and the remote database.

An administrator decides which resources a member can use, sees why the member has that access, and can take it away. Connected applications receive the result. Terms and the split of responsibilities come from [ADR 001](../adr/001-access-model.md).

## Scope

- Resources, member groups, grants to accounts and member groups, and effective access.
- The `entitlements` claim for OIDC clients and entitlement checks for the MCP resource.
- What happens to open sessions when access is removed.
- Search and pagination for the account list, which this feature and the panel need.

Out of scope: plans, billing, grants that expire, nested groups, rules based on attributes, per-client group claims, and the Discourse adapter.

## Authorization

- `owner` and `community_admin` manage resources, member groups, and grants. `member` has no access to these operations.
- [Spec 001](001-admin-api.md) visibility still applies: a `community_admin` cannot see owner accounts, so they cannot add one to a member group, grant to it, or read its access. These requests return `404`.
- Administrators can grant access to themselves. The history records it like any other grant.
- Check the actor's current role inside the write transaction.

## Resources

| Field | Rule |
| --- | --- |
| `key` | Stable identifier sent to clients. Lowercase letters, digits, and hyphens; 1–64 characters; unique; cannot change. |
| `name` | 1–100 characters. Shown to administrators. |
| `url` | Optional HTTPS address of the resource, shown to administrators. Porto does not call it or use it to decide access. |
| `type` | `application` or `api`. Cannot change. |
| `audience` | Required for `api`, not allowed for `application`. The exact resource URL from [Spec 003](003-mcp-oauth.md). |

One connected application can use several `application` resources, for example a public forum with two private areas. [Spec 006](006-oidc-client-management.md) links resources to clients. In the MVP, an `api` resource must match `PORTO_OAUTH_MCP_RESOURCE_URL`, so there can be only one.

## REST contract

All paths require the administrative bearer token and return `Cache-Control: no-store`. Errors use the Spec 001 format.

| Method and path | Purpose | Success |
| --- | --- | --- |
| `GET`, `POST /api/admin/resources` | List or create | `200`, `201` |
| `GET`, `PATCH`, `DELETE /api/admin/resources/{id}` | Read, change `name` or `url`, delete | `200`, `200`, `204` |
| `GET`, `POST /api/admin/member-groups` | List or create (`name`, unique) | `200`, `201` |
| `GET`, `PATCH`, `DELETE /api/admin/member-groups/{id}` | Read, rename, delete | `200`, `200`, `204` |
| `GET /api/admin/member-groups/{id}/members` | List accounts in the group | `200` |
| `PUT`, `DELETE /api/admin/member-groups/{id}/members/{userId}` | Add or remove an account | `204` |
| `GET /api/admin/grants` | List; filter by `resourceId`, `userId`, or `memberGroupId` | `200` |
| `POST /api/admin/grants` | `resourceId` and exactly one of `userId` or `memberGroupId` | `201` |
| `DELETE /api/admin/grants/{id}` | Remove a grant | `204` |
| `GET /api/admin/users/{id}/access` | Effective access and its reasons | `200` |

- **Errors:** `400` for invalid input; `404` for a missing or hidden target; `409` with `key_in_use`, `name_in_use`, `audience_in_use`, or `grant_exists` for duplicates. An `api` resource whose audience is not the configured MCP resource returns `400`.
- **Deletion:** a resource with grants or linked clients, or a member group with members or grants, returns `409 in_use`. Nothing loses access as a side effect of deleting something else.
- **Lists:** resources, member groups, group members, and grants are returned in full, without paging. Filtering grants by a missing or hidden target returns `404`.
- **Clearing a URL:** `PATCH` on a resource accepts `url: null`.
- **Repeated changes:** adding an account already in the group, or removing one that is not, returns `204` and records no event.

### Preview a change

Adding or removing a grant or a group member accepts `?dryRun=true`. It runs the same checks, saves nothing, and returns `200`:

```json
{ "gained": [{ "userId": "…", "resourceId": "…" }], "lost": [], "otherAccounts": 0 }
```

List only real changes: a member who keeps access through another grant does not lose it. `otherAccounts` counts affected accounts the actor cannot see. Return at most 100 entries in each list, plus `gainedTotal` and `lostTotal`. The lists and totals cover only accounts the actor can see. Previewing a duplicate grant returns `409`; previewing a repeated membership change returns empty lists. The result can be out of date by the time the change is saved.

### Effective access

`GET /api/admin/users/{id}/access` returns every resource, whether the account is entitled, and why:

```json
{
  "access": [
    {
      "resource": { "id": "…", "key": "oficina-git", "name": "Laboratório de Git" },
      "entitled": true,
      "reasons": [{ "type": "member_group", "grantId": "…", "memberGroup": { "id": "…", "name": "Oficina" } }]
    }
  ]
}
```

A direct grant has the reason type `direct`. A resource with no applicable grant has `entitled: false` and no reasons.

### Account list

`GET /api/admin/users` accepts `q` (part of a name or email), `group` (administrative role), `memberGroupId`, `resourceId` (entitled accounts), `limit` (default 50, maximum 100), and `cursor`. The response adds `nextCursor`, or `null` on the last page. Unknown, repeated, or invalid parameters return `400`.

## What connected applications receive

An OIDC client gets entitlements only when both conditions hold: an administrator allowed it the `entitlements` scope, and it requested that scope.

```json
{ "sub": "…", "entitlements": ["oficina-git"] }
```

- The claim appears in the ID token and UserInfo. It lists the keys of resources **linked to that client** that the member is entitled to. It never reveals a member's access to other applications.
- A member without access gets an empty array, not a missing claim.
- UserInfo calculates the value on each request. The ID token holds the value from the moment it was issued.
- Porto does not send administrative roles or member group names.

The provider library passes client metadata, but not the client ID, when it builds ID token claims. Store the reference needed to find the client's linked resources in that metadata, and test that one client cannot receive another's entitlements.

### What the application must do

1. Validate the ID token before reading the claim.
2. Compare exact keys and deny protected content if the key is absent, or the claim is missing or malformed.
3. Never infer access from a successful sign-in, an email address, or `sub`.
4. Handle back-channel logout by ending the session identified by `sid`.
5. Not rely on a claim older than **60 minutes**. Read UserInfo again or repeat the authorization request.

### MCP and other APIs

Grants replace `PORTO_OAUTH_MCP_ACCOUNT_IDS`. At token exchange, Porto checks that the account is entitled to the `api` resource whose `audience` matches the request. If not, it returns `access_denied` and issues no token. `PORTO_OAUTH_MCP_RESOURCE_URL` remains as the operator's approval of the audience.

Before upgrading, the operator creates the resource and the grants. After upgrading, Porto ignores the old variable and logs a warning if it is still set. Accounts without a grant are denied.

## Removing access

Access ends when no applicable grant remains, whether a grant or group membership was removed or the account was deleted.

| Where | When it takes effect |
| --- | --- |
| Porto, UserInfo, and new sign-ins | Immediately |
| Open sessions in a client linked to that resource | When the client handles the back-channel logout Porto sends |
| The same session if delivery fails | Within 60 minutes, if the client follows the freshness rule |
| An MCP access token already issued | When it expires, at most 5 minutes later |

- Send a logout token to each linked client that signed the member in during an active Porto session. The Porto session stays open, so the member can return to the application and receive current claims.
- Commit the access change first. A failed delivery does not undo it. Make one attempt per client sign-in and record the result. The administrative request waits for the attempts, at most 5 seconds each and in parallel.
- The current history allows one logout delivery per session and client. That must change: a later sign-out must still notify a client that was notified about an access change.
- Gaining access sends no notice. The member gets it on the next sign-in or UserInfo request.

## Data and history

Add tables for resources, member groups, group memberships, and grants. Enforce uniqueness in the database: resource key, group name, membership, and one grant per resource and target. Deleting an account deletes its memberships and direct grants.

Record `access_granted`, `access_revoked`, `member_group_joined`, and `member_group_left` with the actor and target in the [history](007-authentication-history.md), in the same transaction as the change.

## Acceptance criteria

1. An account with no grant signs in to a simple OIDC client and receives `entitlements: []`. The client shows its public page and denies the protected one.
2. After a direct grant, and separately after joining a group with a grant, the same account opens the protected page.
3. After removal, the client's session ends and the protected page is denied on the next visit. With the logout receiver failing, access still ends within the freshness limit.
4. A member with both a direct and a group grant keeps access when one is removed, and the preview reports no loss.
5. The MCP returns `Hello, Porto!` to an entitled account. Porto issues no token to an account without a grant, including an owner, and none after the grant is removed.
6. Two clients linked to different resources each see only their own keys.
7. A `member` cannot use any of these endpoints. A `community_admin` cannot affect or see an owner account.

## Tests

- **Unit:** entitlement calculation, reasons, preview differences, and key validation.
- **Integration:** database constraints, authorization per operation, concurrent changes to one grant, claims per client in the ID token and UserInfo, MCP denial, and logout after removal.
- **End to end:** criteria 1–3 with one reference OIDC client. Build it from the relying party in [`scripts/test-backchannel-logout.mjs`](../../scripts/test-backchannel-logout.mjs) rather than adding a new application. Criterion 5 uses the Spec 003 client.
