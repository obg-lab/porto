# Product and research context

<!-- impeccable:product-schema 1 -->

**Porto** is the official project name. The goal is to build an open-source, self-hosted, white-label identity and access layer for creators, technical communities, independent schools, and subscription content businesses.

Porto manages who a member is, how they sign in, what they can access, and which applications can trust that identity. Each integration receives only the claims it needs. Porto centralizes these decisions without replacing the tools people use to talk, learn, and publish.

## Who uses Porto

- **Community owner:** Porto's customer. The owner creates and administers a community, connects its resources, and decides which resources to include in each paid plan.
- **Member:** The owner's customer. The member pays the owner for a plan and uses one community account across connected resources.

Administrators and members sign in through the same Porto account system. Access is granted separately: administrative permissions govern what someone can manage, while member entitlements govern which resources they can use. The same account can have both, but neither grants the other.

For example, a member buys a forum-only plan. They can sign in to the forum and the course platform with the same community account. The forum admits them to its private area; the course platform keeps the paid course locked because their plan does not include it.

## White-label member experience

Community administrators can configure the logo, color palette, and heading and body fonts for all Porto-hosted member surfaces. They can change the theme in the admin interface or through an authenticated administrative API, preview changes before publication, and publish the same configuration either way. The theme does not change authentication, entitlements, the Porto admin interface, or external tools. See the [member appearance requirements](design-system.md#member-appearance-requirements) for scope and acceptance criteria.

## Platform

web

## How we got here

The research started with a search for an open-source, self-hosted alternative to Circle, initially using Next.js and PostgreSQL. Building a forum, LMS, CMS, and member portal together would broaden the scope without testing the core idea. The focus shifted to connecting specialized tools: Discourse for communities, Moodle or Frappe LMS for courses, and tools such as Ghost, WordPress, or Payload for content.

We evaluated Keycloak and decided not to use it as the foundation for the product. Porto should offer its own experience for members and administrators while remaining interoperable through OIDC and OAuth 2.0. That does not require writing an OIDC provider from scratch.

## MVP

- Member registration and shared sign-in and session handling for administrators and members, with separate authorization rules.
- An admin panel for managing members, groups, roles, and entitlements.
- Manual access grants without a dependency on automated billing.
- OIDC client registration and federated sign-in for a connected site, product, or resource that supports compatible single sign-on. A Discourse forum is one example.
- Validation of serverless deployment on Azion and persistence with Turso/libSQL.

The MVP succeeds when an administrator grants access, the member signs in to a connected resource with their Porto account, and the resource admits them to the protected content. A member without the grant must be denied that content even if sign-in succeeds. The first resource used to verify this workflow is an open choice.

Out of scope for the MVP: a built-in forum, LMS, or CMS; an integration marketplace; advanced multi-tenancy; complex billing; visual workflow automation; advanced analytics; and a mobile app.

## Naming history

`MemberOS` was already in use on GitHub. `GuildPass` was ruled out because it had been used as an app name and its domains and handles were taken. `FellowGate` was the previous choice because it conveyed access and community.

At the time, RDAP returned 404 for `fellowgate.com`, `fellowgate.net`, and `fellowgate.club`; `x.com/fellowgate` also returned 404. The search found no GitHub repositories with that name, and the Instagram check was inconclusive. These historical findings do not establish current availability, do not apply to Porto, and are not a substitute for registering domains, handles, or trademarks.
