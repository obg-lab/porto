# ADR 001 — Access model

**Status:** Accepted, 2026-12-23. Not implemented; [Spec 004](../specs/004-member-access.md) defines the behavior.

## Context

Porto must let an owner decide which members can use which connected resources. Three questions need one answer before the MVP specs can use consistent terms: what the entities are, who enforces access, and how paid plans will fit later.

The existing `group` field on an account (`owner`, `community_admin`, `member`) controls the administrative API only. It says nothing about resources.

## Decision

### Entities

| Term | Meaning |
| --- | --- |
| **Account** | One identity that can sign in. Administrators and members use the same kind of account. |
| **Administrative role** | `owner`, `community_admin`, or `member`. Stored in the existing `group` field, which keeps its name in the API and database. Never grants access to a resource. |
| **Member group** | A named set of accounts, such as "Oficina". Has no permissions of its own. |
| **Resource** | Something a member can be allowed to use: an area of a connected application, or an API. |
| **Grant** | A record that gives one account, or one member group, access to one resource. An administrator creates and removes it. |
| **Entitlement** | The result: an account is entitled to a resource when at least one grant applies to it, directly or through a member group. Derived, not stored. |

An account of any administrative role can receive grants. Without one, even an owner is not entitled to a resource.

### Who enforces access

**Porto states what the member is entitled to; the resource decides whether to admit them.** Sign-in succeeds without a grant because it only proves identity.

| Porto is responsible for | The resource is responsible for |
| --- | --- |
| Authenticating the member | Validating the token before trusting it |
| Calculating entitlements from current grants | Mapping each resource key to its own protected content |
| Sending each client only the entitlements linked to it | Denying access when the entitlement is absent, or the claim is missing or malformed |
| Notifying connected clients when a member loses access | Ending its local session on that notice, and not relying on old claims |

APIs follow the same split with a different signal. An access token addressed to an API already states that the member may call it, so Porto does not issue one without an entitlement. The API still validates the token and the scope of every call.

### Plans

Plans are not part of the MVP. When billing arrives, a subscription will create and remove grants, and a grant will record that source. Entitlements, claims, and connected resources will not change.

## Alternatives

- **Block sign-in for members without a grant.** One place to enforce, but it confuses identity with access, prevents a client from offering both public and private content, and cannot explain to the member what is missing.
- **Let each resource call Porto for every decision.** Always current, but every page view in every connected tool would depend on Porto's availability and latency.
- **Use administrative roles as access groups.** Less to build, but it breaks the rule that administrative permissions and member access are independent.
- **Send member groups instead of entitlements.** Convenient for tools with their own groups, but it moves the access rules into each tool. An integration adapter can map entitlements to groups where needed.
- **Store entitlements as rows.** Faster reads, but two sources of truth. Reconsider only if measurements justify it.

## Consequences

- A grant change is visible in Porto immediately, but a client that is already signed in holds older claims until it is notified or asks again. Spec 004 sets the limit.
- A connected tool that ignores the claim is not protected by Porto. Each integration must be tested for denial, not only for sign-in.
- Two concepts use the word "group". Documentation and the interface say "administrative role" and "member group" in full.
