# Porto

> Open-source member access for creators, courses and communities.

Porto is being built for community owners who sell access to resources such as private forums, courses, and tools. The owner sets up the community, connects those resources, and decides what each membership includes. Members pay the owner and use one community account to access the resources included in their membership.

The goal is a self-hosted, white-label service for single sign-on (SSO) through OpenID Connect (OIDC). Each connected application receives only the identity and access information it needs to enforce the owner's rules.

Porto connects the tools you already run. It is not a forum, learning management system or content management system.

## Status

The repository contains a Next.js starter with an Azion configuration, not a working Porto installation. The MVP will focus on member registration and sign-in, a small admin panel, manual access grants, OIDC client registration and federated sign-in with Discourse. Automated billing and advanced multi-tenancy are out of scope for this milestone.

Turso/libSQL is the MVP database. Drizzle is the planned data layer. Azion is the first deployment target to validate, not a requirement for self-hosting.

Administrators and members will use the same sign-in system, with separate permissions for managing the community and accessing its resources.

Porto will start as a [modular monolith](docs/architecture.md#modular-monolith): one deployment with explicit module boundaries for future extraction. The frontend uses Server Actions as its backend-for-frontend, while programmatic consumers use a stateless REST API.

## Run the starter locally

```sh
pnpm install
pnpm dev
```

Open <http://localhost:3000>. This runs the starter only; it does not provide authentication, a database or an OIDC issuer.

## Documentation

All project documentation is written in English:

- [Product vision, scope and research context](docs/product.md)
- [Technical direction and architecture](docs/architecture.md)
- [Roadmap and validation criteria](docs/roadmap.md)
- [Design direction and white-label requirements](docs/design-system.md)
- [Repository context for contributors and agents](AGENTS.md)

## License

Porto is intended to be open source. The project license has not yet been selected.
