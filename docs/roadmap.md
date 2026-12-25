# Roadmap

The MVP lets an owner give a member access to a connected resource, and proves that a member without access is denied. Billing is not part of it.

## Where we are

Specs [001](specs/001-admin-api.md), [002](specs/002-federated-sign-in.md), and [003](specs/003-mcp-oauth.md) are implemented. The first two are partly verified on the deployed Azion function; the MCP flow is verified only locally. Each spec's status lists the evidence and the gaps.

Finish these before starting new specs:

- [x] Fix remote queries failing after about 10 idle seconds. The driver reused an expired server stream; each query now uses its own. Verified with a regression test and a local `sqld` server. It is not deployed, and the failure was never reproduced in production.
- [ ] Deploy the Azion firewall rule that limits sign-in and password recovery, and the HTTPS redirect, then verify both on Azion.
- [ ] Verify UserInfo and back-channel logout from the deployed function.

## Definition of done

A spec, or a part of one, is done only when its tests pass and its status says what was verified and where. Every REST operation needs a functional test over HTTP against a running Porto. Every screen needs an end-to-end test in a real browser. Verification on Azion is recorded separately from local verification.

## MVP specs, in implementation order

| Order | Spec | Delivers | Depends on |
| --- | --- | --- | --- |
| 1 (done on localhost) | [004 — Member access](specs/004-member-access.md) | Resources, member groups, grants, and the entitlements sent to applications | [ADR 001](adr/001-access-model.md) |
| 2 (done on localhost) | [006 — OIDC client management](specs/006-oidc-client-management.md) | Edit, disable, and delete applications; replace secrets; link resources | 004 |
| 3 (done on localhost) | [007 — Authentication and security history](specs/007-authentication-history.md) | A readable history of sign-ins and changes | 004 for the new event fields |
| 4 (done on localhost) | [009 — Multi-factor authentication](specs/009-multi-factor-authentication.md) | A second factor, required for administrators | Direct sign-in from 008, delivered with it |
| 5 (done on localhost) | [008 — Administration panel](specs/008-admin-panel.md) | Screens for all of the above | 004, 006, 007, 009 |
| 6 (done on localhost) | [005 — Member accounts](specs/005-member-accounts.md) | Invitations, password recovery, and **Minha conta** | [ADR 002](adr/002-transactional-email.md) and a Resend account |

All six are done on localhost, none is deployed. Sending real invitations and recovery links needs a Resend account and a verified domain.

Specs 004 and 006 depend on each other at one point: 004 needs a client linked to a resource. Deliver the `accessResourceIds` field from 006 with 004.

## MVP acceptance criteria

| Criterion | Spec |
| --- | --- |
| The owner sets up one installation and connects a simple OIDC client and the MCP server. | 003, 004, 006, 008 |
| The owner manages members, member groups, roles, resources, and applications from the panel. After a member pays outside Porto, the owner grants access manually. | 004, 006, 008 |
| A member joins by invitation and recovers a password without help. | 005 |
| A member with a grant opens the protected content, in the OIDC client and through the MCP. | 004 |
| A member without a grant, or whose grant was removed, is denied. The test checks the resource itself, not only the claims. | 004 |
| A member cannot read administrative data or perform administrative operations through a page, Server Action, or REST endpoint. An administrator without a grant cannot open a protected resource. | 001, 004, 008 |
| An administrator cannot use the panel or the administrative API without a second factor. | 009 |
| An administrator can find who signed in and who changed access. | 007, 008 |
| REST requests do not need the same runtime instance. The browser uses Server Actions, not direct API requests. A successful write invalidates affected cached reads. | All |

## Open runtime checks

The original technical spikes are complete except for these points:

- Server-side cache invalidation after a write on Azion, and the cache rules that apply.
- Data surviving instance replacement, tested on purpose.
- An installation that uses neither Azion nor a managed Turso account.
- Session expiration in the deployed environment.

## After the MVP

1. **Discourse.** Write its own spec: group mapping, denial in the private area, and an adapter to end sessions, because its native plugin does not receive back-channel logout.
2. **Plans and billing.** Subscriptions that create and remove grants.
3. **White-label.** The logo, colors, and fonts described in the [member appearance requirements](design-system.md#member-appearance-requirements).

## Project checklist

- [ ] Check availability and reserve a domain and handles for Porto (GitHub, X, and Instagram).
- [ ] Select a license (AGPLv3 and Apache 2.0 are options) and decide separately whether to use an open-core model.
- [ ] Write ADRs for persistence, runtime and deployment, and the OIDC provider as decisions are confirmed. ([Access model](adr/001-access-model.md) and [email](adr/002-transactional-email.md) are written.)
- [ ] Define the first components and white-label tokens based on the [design direction](design-system.md).
- [ ] Publish installation, deployment, and Discourse integration guides once the steps are reproducible.
