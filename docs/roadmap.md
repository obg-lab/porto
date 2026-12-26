# Roadmap

The MVP lets an owner give a member access to a connected resource, and proves that a member without access is denied. Billing is not part of it.

## Where we are

All nine specs, [001](specs/001-admin-api.md) to [009](specs/009-multi-factor-authentication.md), are done and were merged into `main` on 2026-12-25. They were accepted on localhost. Each spec's status lists the evidence.

What is left is tracked as [issues](https://github.com/obg-lab/porto/issues):

| Issue | What is left |
| --- | --- |
| [#3](https://github.com/obg-lab/porto/issues/3) | Deploy the MVP to Azion and fix the preview's configuration |
| [#4](https://github.com/obg-lab/porto/issues/4) | Verify the MVP on the deployed Azion function |
| [#5](https://github.com/obg-lab/porto/issues/5) | Verify a Resend domain and send real emails |
| [#6](https://github.com/obg-lab/porto/issues/6) | Test with a screen reader, a physical phone, and other browsers |
| [#7](https://github.com/obg-lab/porto/issues/7) | Review the sign-in limit for people who share a network |
| [#8](https://github.com/obg-lab/porto/issues/8) | Schedule the history purge |
| [#9](https://github.com/obg-lab/porto/issues/9) | Write a procedure to rotate the signing keys and the auth secret |
| [#10](https://github.com/obg-lab/porto/issues/10) | Require the CI gate before merging into `main` |
| [#11](https://github.com/obg-lab/porto/issues/11) | Choose a license and publish the installation guides |
| [#2](https://github.com/obg-lab/porto/issues/2) | Finish two details of the panel's detail pages |

Deploy ([#3](https://github.com/obg-lab/porto/issues/3)) comes first: [#4](https://github.com/obg-lab/porto/issues/4) and [#5](https://github.com/obg-lab/porto/issues/5) depend on it.

## Definition of done

A spec, or a part of one, is done only when its tests pass and its status says what was verified and where. Every REST operation needs a functional test over HTTP against a running Porto. Every screen needs an end-to-end test in a real browser. Verification on Azion is recorded separately from local verification.

## MVP specs, in implementation order

| Order | Spec | Delivers | Depends on |
| --- | --- | --- | --- |
| 1 | [004 — Member access](specs/004-member-access.md) | Resources, member groups, grants, and the entitlements sent to applications | [ADR 001](adr/001-access-model.md) |
| 2 | [006 — OIDC client management](specs/006-oidc-client-management.md) | Edit, disable, and delete applications; replace secrets; link resources | 004 |
| 3 | [007 — Authentication and security history](specs/007-authentication-history.md) | A readable history of sign-ins and changes | 004 for the new event fields |
| 4 | [009 — Multi-factor authentication](specs/009-multi-factor-authentication.md) | A second factor, required for administrators | Direct sign-in from 008, delivered with it |
| 5 | [008 — Administration panel](specs/008-admin-panel.md) | Screens for all of the above | 004, 006, 007, 009 |
| 6 | [005 — Member accounts](specs/005-member-accounts.md) | Invitations, password recovery, and **Minha conta** | [ADR 002](adr/002-transactional-email.md) and a Resend account |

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

## After the MVP

1. **Discourse.** Write its own spec: group mapping, denial in the private area, and an adapter to end sessions, because its native plugin does not receive back-channel logout.
2. **Plans and billing.** Subscriptions that create and remove grants.
3. **White-label.** The logo, colors, and fonts described in the [member appearance requirements](design-system.md#member-appearance-requirements), with its first components and tokens.
