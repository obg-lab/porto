# Product and research context

<!-- impeccable:product-schema 1 -->

**Porto** is the official project name. The goal is to build an open-source, self-hosted, white-label identity and access layer for creators, technical communities, independent schools, and subscription content businesses.

Porto manages who a member is, how they sign in, what they can access, and which applications can trust that identity. Each integration receives only the claims it needs. Porto centralizes these decisions without replacing the tools people use to talk, learn, and publish.

## Who uses Porto

- **Community owner:** Porto's customer. The owner creates and administers a community, connects its resources, and decides which members can use each resource. Paid plans will automate that decision after the MVP.
- **Member:** The owner's customer. The member uses one community account across connected resources. In the MVP, any payment to the owner happens outside Porto.

Administrators and members sign in through the same Porto account system. Access is granted separately: administrative permissions govern what someone can manage, while member entitlements govern which resources they can use. The same account can have both, but neither grants the other.

For example, the owner gives Ana access to the forum but not to a course. She can sign in to both the forum and the course platform with the same community account. The forum admits her to its private area; the course platform keeps the course locked. When the owner adds her to a member group with access to the course, it opens.

### Porto informs, the resource decides

Signing in proves who Ana is. It does not open protected content. Porto tells each connected application which of its resources she is entitled to, and the application decides what to show. This lets an application offer public and private content to the same person, but it also means that **an application that ignores Porto's answer is not protected by it**. If the owner removes Ana's access, Porto notifies the applications where she is signed in. See [ADR 001](adr/001-access-model.md) for the reasons and [Spec 004](specs/004-member-access.md) for the limits.

After the MVP, a paid plan will add and remove the same access automatically. Connected applications will not need to change.

## White-label member experience

Planned after the MVP. Community administrators will be able to configure the logo, color palette, and heading and body fonts for all Porto-hosted member surfaces. They will change the theme in the admin interface or through an authenticated administrative API, preview changes before publication, and publish the same configuration either way. The theme does not change authentication, entitlements, the Porto admin interface, or external tools. See the [member appearance requirements](design-system.md#member-appearance-requirements) for scope and acceptance criteria.

## Platform

web

## How we got here

The research started with a search for an open-source, self-hosted alternative to Circle, initially using Next.js and PostgreSQL. Building a forum, LMS, CMS, and member portal together would broaden the scope without testing the core idea. The focus shifted to connecting specialized tools: Discourse for communities, Moodle or Frappe LMS for courses, and tools such as Ghost, WordPress, or Payload for content.

We evaluated Keycloak and decided not to use it as the foundation for the product. Porto should offer its own experience for members and administrators while remaining interoperable through OIDC and OAuth 2.0. That does not require writing an OIDC provider from scratch.

## MVP

- Members join by invitation and can recover their password. Administrators and members share sign-in and session handling, with separate authorization rules.
- Multi-factor authentication, required for administrators and optional for members.
- An admin panel for managing members, member groups, administrative roles, resources, applications, and access.
- Manual access grants without a dependency on automated billing.
- OIDC client registration and federated sign-in for a connected site, product, or resource that supports compatible single sign-on. The first two are a simple OIDC client and an MCP server; Discourse follows with its own spec.
- Validation of serverless deployment on Azion and persistence with Turso/libSQL.

The MVP succeeds when an administrator grants access, the member signs in to a connected resource with their Porto account, and the resource admits them to the protected content. A member without the grant must be denied that content even if sign-in succeeds. See the [roadmap](roadmap.md) for the specs that deliver it.

Out of scope for the MVP: open registration; plans and automated billing; white-label settings; a built-in forum, LMS, or CMS; an integration marketplace; advanced multi-tenancy; visual workflow automation; advanced analytics; and a mobile app.

## Naming history

`MemberOS` was already in use on GitHub. `GuildPass` was ruled out because it had been used as an app name and its domains and handles were taken. `FellowGate` was the previous choice because it conveyed access and community.

At the time, RDAP returned 404 for `fellowgate.com`, `fellowgate.net`, and `fellowgate.club`; `x.com/fellowgate` also returned 404. The search found no GitHub repositories with that name, and the Instagram check was inconclusive. These historical findings do not establish current availability, do not apply to Porto, and are not a substitute for registering domains, handles, or trademarks.
