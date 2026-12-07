# Initial roadmap

The first product milestone validates identity and access in Discourse without automated billing. [Spec 001: Administrative authentication and user API](specs/001-admin-api.md) is implemented and verified against local libSQL. It does not establish that Porto runs on Azion or that the remote database transactions meet the same guarantees.

## Technical spikes in order

1. **Next.js + OpenNext + Azion.** Deploy the starter as one application. Verify a dynamic route, static assets, cookie forwarding, a Server Action round trip, and server-side cache invalidation after a write. Document observed limits and relevant cache rules.
2. **Turso/libSQL + Drizzle.** Verify migrations, reads, writes, and atomic operations over HTTP in the target runtime. Confirm that data survives instance replacement. Also verify an installation path that does not depend on the managed service.
3. **Authentication and authorization.** Prototype one account and session system for administrators and members. Verify cookie behavior, session expiration, and invalidation in the target environment. Add automated checks that member entitlements and administrative permissions are evaluated independently.
4. **OIDC provider.** Prototype client registration, discovery, JWKS with persisted keys, and the Authorization Code Flow with a local client. Confirm that only one exchange succeeds when concurrent requests try to redeem the same single-use code.
5. **Discourse.** Verify sign-in and identity claims early. Then confirm group mapping and what happens when access changes. Do not assume the native integration enforces custom claims.

## MVP acceptance criteria

- The community owner sets up one Porto installation for their community and connects its Discourse forum as an OIDC client.
- The owner can manage members, groups, roles, entitlements, and OIDC clients. After a member pays the owner outside Porto, the owner can manually grant access to a private forum area.
- An administrator and a member use the same authentication system. A signed-in member without administrative permission cannot read protected admin data or perform admin operations through a page, Server Action, or REST endpoint. An account with administrative permissions but no member entitlement cannot access an entitlement-protected member resource.
- An authorized member signs in to Discourse with their Porto account and can access the intended private area.
- A member without that permission cannot access the area. The test verifies authorization in Discourse, not just the contents of the claims.
- Application REST requests do not need to reach the same runtime instance. The admin and member UI perform browser-initiated operations through Server Actions, not direct API requests. A successful write invalidates any affected cached reads.

## Project checklist

- [ ] Check availability and reserve a domain and handles for Porto (GitHub, X, and Instagram).
- [ ] Select a license (AGPLv3 and Apache 2.0 are options) and decide separately whether to use an open-core model.
- [ ] Write ADRs for persistence, the access model, runtime and deployment, and the OIDC provider as decisions are confirmed.
- [ ] Define the first components and white-label tokens based on the [design direction](design-system.md).
- [ ] Publish installation, deployment, and Discourse integration guides once the steps are reproducible.
