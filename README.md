# Porto

> Open-source member access for creators, courses and communities.

Porto is being built for community owners who sell access to resources such as private forums, courses, and tools. The owner sets up the community, connects those resources, and decides what each membership includes. Members pay the owner and use one community account to access the resources included in their membership.

The goal is a self-hosted, white-label service for single sign-on (SSO) through OpenID Connect (OIDC). Each connected application receives only the identity and access information it needs to enforce the owner's rules.

Porto connects the tools you already run. It is not a forum, learning management system or content management system.

## Status

The [first increment](docs/specs/001-admin-api.md) provides the administrative REST API: sign-in, user management, and assignment of administrative groups. There is no admin panel, public registration, member sign-in, or OIDC issuer yet. The MVP will add member registration and sign-in, a small admin panel, manual access grants, OIDC client registration, and federated sign-in with Discourse. Automated billing and advanced multi-tenancy are out of scope.

The API uses Better Auth for credentials and Drizzle with libSQL for persistence. Azion is the first deployment target to validate; the instructions below run locally without a managed database account.

Administrators and members will use the same sign-in system, with separate permissions for managing the community and accessing its resources.

Porto will start as a [modular monolith](docs/architecture.md#modular-monolith): one deployment with explicit module boundaries for future extraction. The frontend uses Server Actions as its backend-for-frontend, while programmatic consumers use a stateless REST API.

## Run the admin API locally

Use Node.js 22+ and pnpm. Copy the configuration template before applying migrations:

```sh
pnpm install
cp .env.example .env
```

In `.env`, set `BETTER_AUTH_SECRET` to the output of `openssl rand -hex 32` and replace the initial owner's email and password. The default `DATABASE_URL=file:porto.db` creates a local libSQL database. For a remote database, set `DATABASE_URL` to the primary HTTPS endpoint and set `DATABASE_AUTH_TOKEN` if required. Never commit `.env`. See [`.env.example`](.env.example) for all variables.

```sh
pnpm db:migrate
pnpm db:seed
pnpm dev
```

The seed creates the first `owner`. If an owner already exists, it does nothing and does not need the `PORTO_OWNER_*` settings. You can remove these settings from `.env` after bootstrap; doing so does not change the account's password.

### Sign in and list users

Replace the example credentials with the ones used in your seed. This example uses `curl` and `jq`.

```sh
TOKEN=$(curl --fail-with-body -sS http://localhost:3000/api/admin/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"owner@example.com","password":"YOUR_SEEDED_PASSWORD"}' \
  | jq -er '.accessToken')

curl --fail-with-body -sS http://localhost:3000/api/admin/users \
  -H "Authorization: Bearer $TOKEN"
```

### API contract

| Method and path | Input | Success |
| --- | --- | --- |
| `POST /api/admin/auth/login` | `email`, `password` | `200` with `accessToken`, `tokenType`, and `expiresIn` (seconds) |
| `GET /api/admin/users` | — | `200` with `users` |
| `POST /api/admin/users` | `name`, `email`, `password` (12–128 characters), `group` | `201` with `user` |
| `GET /api/admin/users/{id}` | — | `200` with `user` |
| `PATCH /api/admin/users/{id}` | At least one of `name`, `email`, or `group` | `200` with `user` |
| `DELETE /api/admin/users/{id}` | — | `204` |

Each user has one group: `owner`, `community_admin`, or `member`. Owners can create and manage other owners. Community admins can manage members and other community admins, but cannot view or manage owners or grant ownership. Members cannot use the admin API. No one may delete their own account, and an owner may only be edited, demoted, or deleted by another owner. At least one owner must remain.

Every user endpoint requires a Bearer JWT. The API does not store sessions or issue refresh tokens; sign in again once a token expires. User groups are read from the database on each protected request, so demotion takes effect even while a token is valid. Errors use `{ "error": { "code": "...", "message": "..." } }`.

See the [OpenAPI 3.1 reference](docs/openapi.json) for request and response schemas, authentication, and error examples, and [Spec 001](docs/specs/001-admin-api.md) for authorization rules and acceptance criteria. Update the OpenAPI document in the same change as any API contract change.

Run `pnpm test` for the administrative API integration tests, `pnpm lint` for static checks, and `pnpm build` for a production build. Before exposing the API publicly, enforce HTTPS and configure rate limiting on the login route at your ingress.

## Documentation

All project documentation is written in English:

- [Product vision, scope and research context](docs/product.md)
- [Technical direction and architecture](docs/architecture.md)
- [Roadmap and validation criteria](docs/roadmap.md)
- [Design direction and white-label requirements](docs/design-system.md)
- [Repository context for contributors and agents](AGENTS.md)

## License

Porto is intended to be open source. The project license has not yet been selected.
