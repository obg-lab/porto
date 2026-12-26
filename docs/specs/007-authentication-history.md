# Spec 007 — Authentication and security history

**Status:** Done; closed on 2026-12-25. Approved on 2026-12-23. Implemented and verified on localhost on 2026-12-23: functional tests over HTTP cover criteria 1–5, and integration tests cover the purge and 100,000 events. The history screen belongs to [Spec 008](008-admin-panel.md). [#4](https://github.com/obg-lab/porto/issues/4) covers Azion and the remote database. [#8](https://github.com/obg-lab/porto/issues/8) covers scheduling the purge.

An administrator can answer "did this member sign in?", "why was this person signed out?", and "who changed this access?" without querying the database.

## Scope

- One read-only, filterable list of events.
- The event format shared by all specs, and how long events are kept.

Out of scope: exports, alerts, charts, member-facing history, application logs, IP addresses, browser details, and location.

## Events

Events stay in the existing `auth_events` table. Add an optional `actorId` (the administrator who made a change), `targetType` and `targetId` (what changed), and `details` (a small object with documented fields per type). The first spec implemented adds these columns; Spec 004 is expected to be it.

| Category | Types | Defined in |
| --- | --- | --- |
| `authentication` | `porto_sign_in`, `federated_sign_in`, `admin_sign_in`, `porto_sign_out`, `client_sign_out` | Spec 002 |
| `access` | `access_granted`, `access_revoked`, `member_group_joined`, `member_group_left` | [Spec 004](004-member-access.md) |
| `account` | Invitation, password, and email events | [Spec 005](005-member-accounts.md) |
| `client` | Client registration and changes | [Spec 006](006-oidc-client-management.md) |
| `mfa` | Setup, removal, and recovery events | [Spec 009](009-multi-factor-authentication.md) |

- The category is derived from the type, not stored.
- Never record passwords, codes, tokens, secrets, cookies, or an email address typed for an unknown account.
- Events are append-only. The only change allowed is completing a `pending` delivery.
- Write the event in the same transaction as the change it describes.

## REST contract

`GET /api/admin/auth-events` requires the administrative bearer token and returns `Cache-Control: no-store`.

| Parameter | Rule |
| --- | --- |
| `category`, `type`, `outcome` | Exact values. `type` must belong to `category` if both are given. |
| `userId` | Events where the account is the subject or the actor. No event type has an account as its target yet; include it here when one does. |
| `clientId` | Exact value. Works for deleted clients. |
| `from`, `to` | ISO 8601 with a time zone. `from` is included, `to` is not. |
| `limit`, `cursor` | Default 50, maximum 100. |

Order by time, newest first, then by ID so that events with the same timestamp are neither skipped nor repeated. An event contains `id`, `occurredAt`, `category`, `type`, `source`, `outcome`, `account`, `actor`, `client`, `target`, and `details`. `account`, `actor`, and `client` contain an ID and the current name, or `null` for the name if it was deleted.

The public `id` is a hash, because some internal IDs contain a session ID. Some sign-in and sign-out times have whole-second precision, so events within the same second can appear out of order. An event added while paging can be missed if it sorts before the cursor.

Return `400` for an invalid, unknown, or repeated filter, an invalid cursor, or a cursor whose event was purged. There is no endpoint to create, edit, or delete events.

## Authorization and privacy

- `owner` sees every event. `community_admin` does not see events in which an owner is the account or target. If an owner is only the actor, show the event and replace the actor with `null`. For a `community_admin`, filtering by an owner's ID returns nothing.
- The former role of a deleted account is not recorded, so a `community_admin` does not see events about any deleted account. Visibility follows the current role: after an owner is demoted, their earlier events become visible.
- Do not include session IDs in responses.
- Reading the history is not itself recorded in the MVP.
- Deleting an account keeps its events with the account ID and no name or email. The ID remains personal data while it can be linked to other records.

## Retention

- Keep events for 180 days by default. `PORTO_HISTORY_RETENTION_DAYS` accepts 30 to 730.
- The minimum protects a dependency: Porto uses recent `federated_sign_in` events to find which clients to notify on sign-out, and a browser session can last 7 days.
- Porto has no background worker. The operator schedules `pnpm db:purge-history`, which deletes expired events in batches and prints the count. The same run deletes closed invitations of that age ([Spec 005](005-member-accounts.md#implementation-decisions)). Document that nothing is deleted until it runs.
- 180 days is a product default, not legal advice. The operator is responsible for the period that applies to their community.

## Acceptance criteria

1. After a sign-in, a failed password, a federated sign-in, and a sign-out, an owner finds all of them by account, in order.
2. An access change shows who made it, for whom, and for which resource.
3. Paging returns each event once, including events with equal timestamps and events added while paging.
4. A `community_admin` cannot find an owner's events with any filter. A `member` receives `403`.
5. No response contains a credential, token, secret, session ID, or an email typed for an unknown account.
6. The purge removes only events older than the period and does not break sign-out notices for active sessions.

## Tests

- **Unit:** filter validation, category mapping, and cursor encoding.
- **Integration:** visibility by role, paging, deleted accounts and clients, purge limits, and query time with 100,000 events using an index.
- **End to end:** covered by the panel's history screen in [Spec 008](008-admin-panel.md).
