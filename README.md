# Porto

> Open-source member access for creators, courses and communities.

Porto is being built for community owners who sell access to resources such as private forums, courses, and tools. The owner sets up the community, connects those resources, and decides what each membership includes. Members pay the owner and use one community account to access the resources included in their membership.

The goal is a self-hosted, white-label service for single sign-on (SSO) through OpenID Connect (OIDC). Each connected application receives only the identity and access information it needs to enforce the owner's rules.

Porto connects the tools you already run. It is not a forum, learning management system or content management system.

## Status

The [first increment](docs/specs/001-admin-api.md) provides the administrative REST API. [Spec 002](docs/specs/002-federated-sign-in.md) adds browser SSO for existing accounts, OIDC client registration, authentication history, and federated logout for compatible clients. [Spec 003](docs/specs/003-mcp-oauth.md) adds OAuth authorization for an MCP server. [Spec 009](docs/specs/009-multi-factor-authentication.md) requires a second factor for administrators, and [Spec 008](docs/specs/008-admin-panel.md) adds the administration panel. [Spec 005](docs/specs/005-member-accounts.md) adds invitations, email verification, password recovery, and the members' account page. The MVP specs are done and accepted on localhost. The current version is not deployed yet ([#3](https://github.com/obg-lab/porto/issues/3)); see the [roadmap](docs/roadmap.md). Plans, automated billing, and advanced multi-tenancy are outside the MVP.

The API uses Better Auth for credentials and Drizzle with libSQL for persistence. Azion is the first deployment target to validate; the instructions below run locally without a managed database account.

Administrators and members will use the same sign-in system, with separate permissions for managing the community and accessing its resources.

Porto will start as a [modular monolith](docs/architecture.md#modular-monolith): one deployment with explicit module boundaries for future extraction. The frontend uses Server Actions as its backend-for-frontend, while programmatic consumers use a stateless REST API.

## Run the admin API locally

Use Node.js 22+ and pnpm. Copy the configuration template before applying migrations:

```sh
pnpm install
cp .env.example .env
```

In `.env`, set `PORTO_BETTER_AUTH_SECRET` to the output of `openssl rand -hex 32` and replace the initial owner's email and password. The default `PORTO_DATABASE_URL=file:porto.db` uses a local libSQL file in Node.js. Never commit `.env`. See [`.env.example`](.env.example) for all variables.

When upgrading an existing installation, add `PORTO_` to each previously unprefixed Porto variable in `.env` and in the deployment environment, preserving its value. Already prefixed names such as `PORTO_OWNER_EMAIL` are unchanged. Restart Porto after renaming; the old names are not read.

For Turso, use the database URL returned by Turso and a database auth token with write permissions:

```dotenv
PORTO_DATABASE_URL=libsql://your-database-your-org.turso.io
PORTO_DATABASE_AUTH_TOKEN=your-database-auth-token
```

Remote connections use the [Turso Database Serverless integration](https://orm.drizzle.team/docs/sqlite/connect-turso-serverless) (`drizzle-orm/tursodatabase-serverless` and `@tursodatabase/serverless`). It does not load the native SQLite binary. When running on Azion, configure these variables in the function environment too; do not use a `file:` URL there. Run migrations and the initial seed from Node.js with the same remote database settings before starting the app. They set up the selected database; they do not copy accounts from `porto.db`.

```sh
pnpm db:migrate
pnpm db:seed
pnpm dev
```

The seed creates the first `owner`. If an owner already exists, it does nothing and does not need the `PORTO_OWNER_*` settings. You can remove these settings from `.env` after bootstrap; doing so does not change the account's password.

When upgrading, run `pnpm db:migrate` before starting the new version: it adds the tables of the second factor.

### Administration panel

Open `/admin` and sign in as an `owner` or `community_admin` to manage members, access, applications, and the history. Set `PORTO_COMMUNITY_NAME` to show your community's name there; it does not change anything else about access. [Spec 008](docs/specs/008-admin-panel.md) describes the panel.

### Second factor

Administrators need a second factor: a six-digit code from an authenticator app (TOTP), or one of ten single-use recovery codes. Members can use one too. Porto stores the secret encrypted and the recovery codes as keyed hashes, both derived from `PORTO_BETTER_AUTH_SECRET`. **Changing that secret makes every second factor unusable**; reset them afterwards.

Setup happens in the browser after a password sign-in. Until it is done, an administrator can still sign in to connected applications, but cannot open the panel or use the administrative API. There is no setting that turns this off.

An `owner` or `community_admin` can reset another account's second factor with `DELETE /api/admin/users/{id}/mfa` (a `community_admin` only for members). If the only owner loses the device and the recovery codes, run this with the same database settings and `PORTO_BETTER_AUTH_*` values as the app:

```sh
pnpm owner:reset-mfa --email owner@example.com
```

It accepts only owner accounts, ends their browser sessions, records the event, and leaves the password unchanged. The owner then signs in and sets up the second factor again.

### Connect an OIDC application

To test resource-bound OAuth with FastMCP Edge, follow [Spec 003's local walkthrough](docs/specs/003-mcp-oauth.md#run-the-local-test).

1. Add the application's exact HTTPS logout receiver to `PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS`.
2. Use an `owner` or `community_admin` bearer token to call [`POST /api/admin/oidc/clients`](docs/openapi.json) with `name`, `redirectUris`, `allowedScopes` (including `openid`), and `backchannelLogoutUri`.
3. Configure the application to use `/.well-known/openid-configuration` on `PORTO_BETTER_AUTH_URL` for discovery. Use the returned client ID and secret, Authorization Code with PKCE (`S256`), and `client_secret_basic`. Keep the secret on the application's backend.
4. The application must validate the logout token and clear its session before acknowledging back-channel logout. See the [logout contract and compatibility notes](docs/specs/002-federated-sign-in.md#authentication-history).

### Sign in and list users

For an interactive alternative, open the [Bruno collection](docs/bruno/README.md). It includes login, user management, OIDC discovery, and client registration.

Replace the example credentials with the ones used in your seed. This example uses `curl` and `jq`.

The account needs a [second factor](#second-factor). Send the current code as `totp`, or an unused recovery code as `recoveryCode`:

```sh
TOKEN=$(curl --fail-with-body -sS http://localhost:3000/api/admin/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.com","password":"YOUR_SEEDED_PASSWORD","totp":"123456"}' \
  | jq -er '.accessToken')

curl --fail-with-body -sS http://localhost:3000/api/admin/users \
  -H "Authorization: Bearer $TOKEN"
```

### API contract

| Method and path | Input | Success |
| --- | --- | --- |
| `POST /api/admin/auth/login` | `email`, `password`, and `totp` or `recoveryCode` | `200` with `accessToken`, `tokenType`, and `expiresIn` (seconds) |
| `GET /api/admin/users` | Optional filters, `limit` (default 50), and `cursor` | `200` with `users` and `nextCursor` |
| `POST /api/admin/users` | `name`, `email`, `password` (12–128 characters), `group` | `201` with `user` |
| `GET /api/admin/users/{id}` | — | `200` with `user` |
| `PATCH /api/admin/users/{id}` | At least one of `name`, `email`, or `group` | `200` with `user` |
| `DELETE /api/admin/users/{id}` | — | `204` |
| `DELETE /api/admin/users/{id}/mfa` | — | `204` |
| `POST /api/admin/users/{id}/email-verifications` | — | `201` with `emailVerification` |
| `GET /api/admin/invitations` | Optional `status`, `limit` (default 50), and `cursor` | `200` with `invitations` and `nextCursor` |
| `POST /api/admin/invitations` | `email`, `group` (default `member`) | `201` with `invitation` |
| `POST /api/admin/invitations/{id}/deliveries` | — | `201` with `invitation` |
| `DELETE /api/admin/invitations/{id}` | — | `204` |

Each user has one group: `owner`, `community_admin`, or `member`. Owners can create and manage other owners. Community admins can manage members and other community admins, but cannot view or manage owners or grant ownership. Members cannot use the admin API. No one may delete their own account, and an owner may only be edited, demoted, or deleted by another owner. At least one owner must remain.

Every user endpoint requires a Bearer JWT. The API does not store sessions or issue refresh tokens; sign in again once a token expires. User groups are read from the database on each protected request, so demotion takes effect even while a token is valid. Errors use `{ "error": { "code": "...", "message": "..." } }`.

See the [OpenAPI 3.1 reference](docs/openapi.json) for request and response schemas, authentication, and error examples, and [Spec 001](docs/specs/001-admin-api.md) for authorization rules and acceptance criteria. Update the OpenAPI document in the same change as any API contract change.

Run `pnpm test` for the administrative API integration tests, `pnpm lint` and `pnpm typecheck` for static checks, and `pnpm build` for a production build. `pnpm test:functional` sends HTTP requests to a disposable Porto and needs `openssl`. `pnpm test:e2e` also needs Chromium (`pnpm exec playwright install chromium`), the Azion CLI, and a checkout of [fastmcp-oauth](https://github.com/egermano/fastmcp-oauth) with its dependencies installed, at `../fastmcp-oauth` or in `PORTO_MCP_POC_DIR`. Neither reads your `.env`. Before exposing the API publicly, enforce HTTPS and configure rate limiting at your ingress for every route that takes credentials, including password recovery. On Azion, the `firewall` section of [`azion.config.cjs`](azion.config.cjs) does this: 20 `POST` requests per minute for each client IP on each edge node, except `/oauth/`. It is configuration, applied by the deploy, not application code.

`pnpm verify` starts a disposable Porto and drives it in a real browser, one command at a time, to check work as a person would. See the [verify-porto skill](.agents/skills/verify-porto/SKILL.md); its evidence goes to `.verify/`.

[CI](.github/workflows/ci.yml) runs on every pull request and on `main`, on clean machines and without secrets: lint with no warnings allowed, types, migrations that match the schema, the unit, functional, and end-to-end suites, and `azion build`, which includes the Next.js build. The **CI gate** job passes only when all of them do. When you add a job, add it to the gate; `tests/ci.test.ts` checks this.

`scripts/verify-deployment.mjs` checks a running deployment. It needs the owner's second factor already set up and `PORTO_VERIFY_OWNER_CODE` with a current code or an unused recovery code; see the top of the script for its other settings.

### Invitations and email

Set the `PORTO_EMAIL_*` variables in [`.env.example`](.env.example) to send invitations, verification links, password recovery links, and notices through Resend (see [ADR 002](docs/adr/002-transactional-email.md)). The provider receives recipients' addresses and single-use links. A sender on Resend's own `resend.dev` domain is for testing: it delivers only to the address of the Resend account, so invite members only after verifying your own domain. Quotas are the provider's: Resend's free plan allowed 100 emails per day (reset at 00:00 UTC) and 3,000 per month when checked on 2026-12-24. Invitations, verification, recovery, and notices share them, so a large batch of invitations can stop password recovery for the rest of the day. An invitation refused this way shows `delivery: "failed"` and can be sent again; a recovery request gives its usual answer and only the log shows the failure (`rate_limited`). For local development, `PORTO_EMAIL_PROVIDER=outbox` writes messages to `.porto-outbox/`. Without email, sign-in works; an invitation is kept with `delivery: "failed"`.

Accounts created by the seed or the API have unverified addresses, and only a verified address can receive a recovery link. Changing a password rejects the account's older administrative tokens. When upgrading, run `pnpm db:migrate` before starting the new version: it adds the tables for invitations and links.

### Authentication history

`GET /api/admin/auth-events` lists sign-ins, sign-outs, second-factor, invitation, email, and password events, and access and client changes, newest first. It needs an `owner` or `community_admin` token; see the [OpenAPI reference](docs/openapi.json) for its filters and [Spec 007](docs/specs/007-authentication-history.md) for what each role can see. A `community_admin` does not see events about owners or about deleted accounts.

Events, and invitations after they are accepted, canceled, or expired, are kept for `PORTO_HISTORY_RETENTION_DAYS` days: 180 by default, from 30 to 730. Porto has no background worker, so **nothing is deleted until you run** the purge, for example once a day from your scheduler, with the same database settings as the app:

```sh
pnpm db:purge-history
```

It deletes both, prints how many of each, and is safe to run again. It keeps the sign-ins of sessions that are still active, which Porto needs to send sign-out notices. The default period is a product choice, not legal advice: set the one that applies to your community.

### API logging

Porto emits one JSON object per log line to the server console. `PORTO_LOG_LEVEL=info` is the default: it reports REST and OIDC request outcomes (operation, status, duration, and request ID), successful and rejected sign-ins, administrative writes, and back-channel logout delivery. Set `PORTO_LOG_LEVEL=debug` and restart Porto to see internal checkpoints for request validation, authentication, database statement types and SQL text (without bound parameters), and audit writes. `warn` and `error` are also supported.

Error and warning entries include the error name, message, code, stack, and cause chain so a failure can be diagnosed without reproducing it. Porto masks configured secrets, email addresses, and values whose field name indicates a credential. It does not log request or response bodies, URL paths supplied by callers, query strings, cookies, account IDs, or bound SQL parameters. The database table `auth_events` remains the durable authentication history.

To investigate a response in Bruno, copy its `X-Request-Id` header and search the logs for that `requestId`. An unexpected administrative failure also returns the same value as `error.requestId` in the JSON body. Porto generates a fresh ID for each administrative request and does not trust IDs from clients. Public OIDC responses do not expose the ID, so cacheable responses cannot replay an old one. A redirect status records a protocol response, not necessarily a successful sign-in. Review proxy or platform access-log settings separately to keep sensitive URLs and headers out of those logs.

## Documentation

All project documentation is written in English:

- [Product vision, scope and research context](docs/product.md)
- [Technical direction and architecture](docs/architecture.md)
- [Roadmap and validation criteria](docs/roadmap.md)
- Specs in [`docs/specs`](docs/specs) and decision records in [`docs/adr`](docs/adr)
- [Design direction and white-label requirements](docs/design-system.md)
- [Repository context for contributors and agents](AGENTS.md)

## License

Porto is intended to be open source. The project license has not yet been selected.
