# Porto

> Open-source member access for creators, courses and communities.

Porto is being built as a self-hosted, white-label layer for member identity and access. It aims to centralize authentication, billing-aware membership, roles, groups and entitlements, then share approved identity and access claims with Discourse, learning platforms, content sites and custom apps through OpenID Connect (OIDC).

Porto connects the tools you already run. It is not a forum, learning management system or content management system.

## Status

The repository contains a Next.js starter with an Azion configuration, not a working Porto installation. The MVP will focus on member registration and sign-in, a small admin panel, manual access grants, OIDC client registration and federated sign-in with Discourse. Automated billing and advanced multi-tenancy are out of scope for this milestone.

Turso/libSQL is the MVP database. Drizzle is the planned data layer. Azion is the first deployment target to validate, not a requirement for self-hosting.

## Run the starter locally

```sh
pnpm install
pnpm dev
```

Open <http://localhost:3000>. This runs the starter only; it does not provide authentication, a database or an OIDC issuer.

## Documentation

Working documents are in Brazilian Portuguese:

- [Product vision, scope and research context](docs/product.md)
- [Technical direction and architecture](docs/architecture.md)
- [Roadmap and validation criteria](docs/roadmap.md)
- [Design direction and white-label requirements](docs/design-system.md)
- [Repository context for contributors and agents](AGENTS.md)

## License

Porto is intended to be open source. The project license has not yet been selected.
