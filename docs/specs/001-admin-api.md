# Spec 001 — Administrative authentication and user API

**Status:** Done; closed on 2026-12-25. Verified with local libSQL and, on 2026-12-23, on the deployed Azion function with remote Turso: sign-in, account create/read/edit/delete, role checks, and concurrent creation with one email. The last-owner rule was tested only locally, to avoid risking the real owner. Login rate limiting and the HTTPS redirect are configured in the repository; [#4](https://github.com/obg-lab/porto/issues/4) covers checking them on Azion.

## Scope

Starting from an empty database, an operator can apply migrations, seed the first owner, and sign in through the REST API. The owner can create accounts and manage their administrative access by changing their group.

This increment adds no UI, public registration, member sign-in, password recovery or rotation endpoint, custom groups, per-operation grants, member entitlements, or OIDC. Administrative groups determine access to this API only; they do not grant access to community resources.

## Authorization

Each account belongs to exactly one group. Other documents call this the **administrative role**, to distinguish it from the member groups in [Spec 004](004-member-access.md).

| Group | Access |
| --- | --- |
| `owner` | List and read any account. Create accounts in any group and edit, promote, demote, or delete other accounts, including other owners. |
| `community_admin` | List, read, create, edit, and delete non-owner accounts, subject to the self-deletion rule. Assign `member` or `community_admin`. Cannot grant `owner` or modify owner accounts. |
| `member` | No administrative API access. Correct credentials do not yield an admin token. |

No account may delete itself. An owner cannot edit or demote their own account; another owner must do it. Once bootstrapped, the API must preserve at least one owner. Mutations check the actor's current permissions and the target's group inside the write transaction. Concurrent operations that target the remaining owners must not both remove ownership.

## REST contract

See the [OpenAPI reference](../openapi.json) for the full machine-readable contract, including schemas, headers, and error examples.

| Method and path | JSON request fields | Success |
| --- | --- | --- |
| `POST /api/admin/auth/login` | `email`, `password`, and either `totp` or `recoveryCode` ([Spec 009](009-multi-factor-authentication.md)) | `200` with `accessToken`, `tokenType` (`Bearer`), and `expiresIn` (seconds) |
| `GET /api/admin/users` | — | `200` with `users`, ordered by email; owners are omitted for a `community_admin` |
| `POST /api/admin/users` | `name`, `email`, `password`, `group` | `201` with `user` |
| `GET /api/admin/users/{id}` | — | `200` with `user` |
| `PATCH /api/admin/users/{id}` | At least one of `name`, `email`, or `group` | `200` with `user` |
| `DELETE /api/admin/users/{id}` | — | `204`, no body |

User responses expose only `id`, `name`, `email`, and `group`, and `mfaEnabled` when read or listed. Email is trimmed, lowercased, and unique. The account ID does not change when the email changes. Passwords supplied at account creation must be 12–128 characters.

API errors use `{ "error": { "code": "...", "message": "..." } }`. Invalid input returns `400`; invalid credentials, an invalid or expired Bearer token, or a token for a deleted account return `401`. A forbidden operation returns `403`, including self-deletion and use of a still-valid token after demotion to `member`. A missing account returns `404`; a `community_admin` reading an owner by ID also receives `404`. Duplicate emails return `409`.

## Authentication and persistence

Better Auth hashes passwords and verifies credentials against the shared identity model. Its session and registration routes are not exposed. The administrative login issues a short-lived JWT for `Authorization: Bearer`. It carries a stable account ID and does not carry groups or entitlements. Verification checks the signature, issuer, administrative audience, and expiration. Each protected request reads the account's current group from the database; no cookies, persisted sessions, or refresh tokens are used. API handlers set `Cache-Control: no-store`.

The initial Drizzle migration creates the libSQL identity and credential tables. The seed creates the first `owner` from environment-provided credentials. If any owner already exists, it makes no changes and does not require bootstrap credentials. Rerunning it does not reset passwords or restore a former owner's privileges.

Installation settings are documented in [`.env.example`](../../.env.example): database URL and optional token, authentication origin and signing secret, JWT lifetime, and bootstrap owner credentials. Real settings belong in `.env`, which is ignored by Git. See the [README](../../README.md#run-the-admin-api-locally) for setup, seed, and HTTP examples.

## Acceptance and remaining validation

- A local HTTP smoke test applied the migration, seeded the owner, reran the seed without bootstrap credentials, and used a login JWT to list users.
- [Integration tests](../../tests/admin.test.ts) cover repeatable seeding, JWT use across two API instances without cookies, missing/invalid/expired tokens, group changes taking effect on the next request, restrictions on owner management and self-deletion, and concurrent owner deletion and demotion.
- Before public deployment, enforce HTTPS and rate limiting on the login route at ingress. Migrations through the Azion runtime are not applicable; the operator runs them with `pnpm db:migrate`. Browser sessions, MFA, and administrative audit logging are not part of this increment; see Specs [007](007-authentication-history.md), [008](008-admin-panel.md), and [009](009-multi-factor-authentication.md).
