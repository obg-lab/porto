# Architecture and technology stack

## Decisions and assumptions

| Area | Initial direction |
| --- | --- |
| Application shape | One modular monolith: one application and one deployable unit for the MVP, with explicit module boundaries so modules can be extracted later if needed. |
| Persistence | **Turso/libSQL** is the MVP database. PostgreSQL is no longer a requirement. Use one dialect and one set of migrations. |
| Data layer | **Drizzle** is the initial choice. Verify the HTTP driver and required atomic operations in the target runtime. |
| Web | The current starter uses Next.js, TypeScript, and Tailwind CSS. |
| Deployment | OpenNext on Azion is the first target to validate. Avoid relying on long-running processes and separately verify a self-hosted setup that does not require Azion. |
| Authentication | Administrators and members share one identity system. [Spec 001](specs/001-admin-api.md) uses Better Auth credentials and stateless Bearer JWTs for the admin API, verified locally. Member sign-in and target-runtime validation are still pending. |
| Federation | Evaluate a mature OIDC provider in the target runtime first. A custom implementation is not the default. |
| Installation | One installation per community. Full multi-tenancy is outside the MVP. |

[libSQL](https://github.com/tursodatabase/libsql) is derived from SQLite. Neither HTTP nor Drizzle makes migrations portable to PostgreSQL. For self-hosting, verify installation, migrations, backups, and restores without relying on a managed service account.

## Modular monolith

Start with a single application and deployment. Organize code around capabilities such as identity, membership and access, federation, and integrations. Each module owns its business rules and persistence access and exposes explicit interfaces for other modules. Do not import another module's internals or access its tables directly. Keep HTTP, UI, and persistence details out of domain rules.

Server Actions and REST handlers are separate entry points to the same application use cases. Call those use cases in-process; do not introduce internal HTTP calls, separate services, or separate databases just to prepare for a possible split. Extract a module only when a concrete operational need justifies it.

| Surface | Responsibilities and isolation |
| --- | --- |
| Auth | Shared identity, credentials, and session handling for administrators and members. Registration, sign-in, sign-out, account recovery, rate limits, and abuse protection. |
| Admin | Members, groups, roles, entitlements, OIDC clients, and integrations. RBAC, MFA for administrators, and auditing of sensitive actions. |
| OIDC | Discovery, JWKS, authorization, token exchange, and UserInfo. No dependency on the admin UI; shares the initial deployment. |
| Member portal (future) | Profile, access status, and links to integrated platforms, with community branding. |
| Billing (future) | Checkout and customer portal. Stripe is the initial candidate; Lemon Squeezy may follow. A billing outage should not block sign-in. |
| Webhooks and jobs (future) | Verify signatures, deduplicate events, and run asynchronous jobs with retries without relying on a long-running web process. |

Use route-specific cache and security policies within the shared deployment where supported. These boundaries leave room to separate deployments later without changing the public contracts. Use a canonical, stable issuer from the first external client test.

## Shared authentication, separate authorization

Authentication establishes who is signed in, not what they can do. Administrators and members use the same account system. Different entry points or branding do not imply separate accounts or authentication systems.

- **Administrative permissions** are granted explicitly. Check the required permission for each administrative operation, including protected reads, on the server. Member registration, groups, plans, and resource entitlements do not confer administrative permissions.
- **Member access** is determined separately by membership and resource entitlements. An administrative role does not implicitly grant access to member-only resources. The same account may have both kinds of access if authorized independently.
- Enforce these rules consistently in protected pages, Server Actions, and REST handlers through shared authorization policies. Deny access by default; hiding an admin menu or button is not an authorization check.
- Keep Porto administrative permissions out of claims sent to connected member resources. Map only the member claims needed by each integration.

## REST API

- Expose resource-oriented REST endpoints for programmatic consumers and integrations. Use HTTP methods and status codes consistently, with a consistent error format.
- Keep request handling stateless: each request carries the context needed to authenticate and authorize it. Requests must not rely on instance affinity or in-memory state from earlier requests. Persist durable state in the appropriate backing store.
- Keep REST handlers thin: validate input, establish the caller's identity and permissions, invoke the application use case, and map its result to HTTP.
- OIDC/OAuth 2.0 endpoints and provider webhooks follow their protocol contracts rather than the resource-oriented REST conventions.

## Frontend BFF and caching

- Use Next.js Server Actions as the backend-for-frontend (BFF) for browser-initiated operations. For initial page reads, Server Components can call the same server-only query functions directly. Neither path should call the monolith's own REST API over HTTP.
- Do not call Porto's REST API or third-party APIs directly from browser code. The browser invokes Server Actions for application operations; standard navigation and OIDC redirects are not direct API calls by the frontend.
- Validate untrusted input and check authentication and authorization on the server for each protected operation. Return only the data the UI needs.
- Cache server-side reads when the data can safely be reused. Define the cache scope and freshness policy, and invalidate affected data after successful writes, regardless of the entry point. Do not place sessions, tokens, or member-specific responses in shared caches or use stale data to authorize access.

## OIDC contract to validate

For single sign-on, a forum or course platform acts as an OIDC client: it relies on Porto to identify the member, then enforces access to its own content. Discourse is the first integration to validate.

For a protected API or a compatible Model Context Protocol (MCP) server, a client presents an OAuth 2.0 access token on the member's behalf, and the resource server validates it and checks permission for the requested operation. [Spec 003](specs/003-mcp-oauth.md) covers the local FastMCP proof of concept, independently of Discourse sign-in.

- Discovery: `/.well-known/openid-configuration`; JWKS: `/oauth/jwks.json`.
- Authorization Code Flow: `/oauth/authorize`, `/oauth/token`; UserInfo: `/oauth/userinfo`. Add revocation and refresh tokens only if a use case requires them.
- Discovery and JWKS are public and can be cached according to the key rotation policy. Keep session, token, and UserInfo responses out of shared caches. In the Azion spike, check whether the starter's generic `.json` rule routes requests to the dynamic JWKS endpoint correctly.
- Use strict redirect URI validation, PKCE, and atomic redemption of single-use codes. Signing keys must not rely on a single instance's memory. Key rotation must preserve the ability to validate unexpired tokens. Do not log tokens, secrets, or codes.
- Keep `sub` stable and independent of email. Consider `email`, `email_verified`, `name`, and `preferred_username` based on scope and need. `roles`, `groups`, `entitlements`, and `plan` are application-specific claims. Release them per client rather than sending them to every client by default.

## Domain model and integrations

Keep identity and sessions (`users`, `accounts`, `sessions`) separate from community membership (`members`) and access rules (groups, roles, and entitlements). Plans describe what is offered, subscriptions track billing status, and entitlements describe what a member can actually access. Start with manual grants and define how billing changes affect access before integrating payments. Record the entity relationships in a dedicated ADR.

Share access rules across interfaces without coupling them to any one interface. Add an access snapshot only if measurements justify it. Group mapping and other Discourse-specific behavior belong in the integration adapter, not the core. Moodle and Frappe LMS are candidates for the second phase; WordPress, Ghost, and custom applications come later.

Persist security events when an operation requires a durable audit trail. Keep enrichment, exports, and email delivery off the critical paths for sign-in and token exchange.
