# Product

<!-- impeccable:product-schema 1 -->

Short summary for design work. [docs/product.md](docs/product.md) is the source; [Spec 008](docs/specs/008-admin-panel.md) defines the panel. Derived from those documents, not from an interview.

## Platform

web

## Users

- **Community owner or administrator:** usually on a desktop, between other tasks, with a concrete question such as "Ana paid; how do I let her in?" or "Why can't Ana open the lab?" The job is to give a member access and see that it worked.
- **Member:** uses one community account across connected tools.

## Product Purpose

Porto decides who a member is, how they sign in, and what they can access, and tells connected applications. The application decides what to show.

## Capabilities and Constraints

- One installation serves one community. Interface copy is in Brazilian Portuguese.
- Administrative permissions and member entitlements are separate.
- The panel does not use the community's theme. WCAG 2.2 AA; no task is desktop-only.

## Brand Commitments

Dependable as infrastructure, welcoming as a community's front door. Manrope and Inter, petroleum `#123D43`, lime `#D9F58D`, ivory `#F6F5EF`. See [design direction](docs/design-system.md).
