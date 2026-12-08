# Porto — repository guide

## Non-negotiables

1. **Use the `xp` skill for every programming task.** Load and follow it before making code changes, regardless of the scope or whether the result is a feature, bug fix, refactor, script, or spike. If the skill is unavailable, stop and tell the user before implementing.
2. **Every implementation must include automated tests.** Use red–green–refactor for new or changed behavior, add regression tests for bug fixes, and verify that tests protect the behavior before refactoring. If coverage is missing, add it. Tests belong in the same change as the implementation and must pass before the work is complete. Manual checks, lint, and a successful build do not replace tests.
3. **Follow [The Practical Test Pyramid](https://martinfowler.com/articles/practical-test-pyramid.html).** Use many fast unit tests for behavior and edge cases, fewer focused integration or contract tests for boundaries, and a small set of end-to-end tests for critical journeys. Test each behavior at the lowest layer that gives enough confidence; don't duplicate it across layers without a reason.
4. **Every environment variable owned by Porto must start with `PORTO_`.** This applies to the app, repository scripts, tests, deployment configuration, and examples. Do not introduce unprefixed aliases. Keep names mandated by external runtimes and tools, such as `NODE_ENV`, unchanged.

## Project guidelines

- Start with the [README](README.md) and the [product overview](docs/product.md) to understand the scope.
- Read the [architecture](docs/architecture.md) to distinguish decisions from open questions, and check the [roadmap](docs/roadmap.md) before starting a spike. For UI work, read the [design direction](docs/design-system.md).
- Porto connects external tools through shared identity and access. Do not build a forum, LMS, CMS, automated billing, or advanced multi-tenancy as part of the MVP.
- In the MVP, one installation serves one community.
- Keep Turso/libSQL as the only database dialect for the MVP. Do not claim support for other databases, deployment targets, or self-hosting until verified.
- Write all project documentation in English, including contributor guides, internal notes, and ADRs. In ADRs, record the context, alternatives, and consequences of decisions. Do not mark experiments complete without evidence.
- For changes to the starter, use the commands in `package.json`; `pnpm lint` runs static checks. Keep secrets, credentials, and real member data out of code, examples, and logs.
- Before using ui-sdk, follow the `ui-sdk` skill if installed and read `node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, search `node_modules/@ui-sdk/react/docs/core.md` by heading and read `node_modules/@ui-sdk/react/docs/rendering.md`.

## Architecture rules

- Build Porto as one deployable modular monolith. Keep domain logic and persistence behind module interfaces; do not reach into another module's internals or add network calls between modules in the same application.
- Use one [authentication system for administrators and members](docs/architecture.md#shared-authentication-separate-authorization). Check administrative permissions and member entitlements independently on the server. Deny access by default: sign-in, membership, and paid plans grant no administrative permissions, and administrative roles grant no member entitlements.
- Make application APIs stateless and resource-oriented REST. Authenticate and authorize each protected request without relying on state held by a previous request's instance. Keep OIDC/OAuth 2.0 and webhook endpoints compliant with their own protocols.
- Update [`docs/openapi.json`](docs/openapi.json) in the same change as any REST API contract change, including requests, responses, status codes, headers, authentication, or permissions. Run `pnpm test`; the OpenAPI coverage test checks that documented paths and methods match the route handlers. Review changes to existing operations against the spec even when that test passes.
- Use Server Actions as the frontend BFF for browser-initiated operations. Use server-only queries for initial Server Component reads. Never call Porto's REST API or third-party APIs directly from browser code. Server Actions and REST handlers share application use cases rather than calling each other over HTTP.
- Validate input and enforce permissions on the server. Cache safe reads, invalidate affected caches after successful writes, and keep private data out of shared caches. Do not authorize access from stale data. See [architecture](docs/architecture.md) for details.

## UI/UX workflow

Use the `impeccable` skill for every UI/UX implementation, including small changes to existing components and interactions. Choose the workflow that fits the task from the [Impeccable command reference](https://impeccable.style/docs/#command-reference):

- **Design:** Describe the new interface or redesign to Impeccable. Use `shape` when the workflow needs a brief before implementation.
- **Improve:** Choose a focused command such as `clarify` for confusing form messages, `adapt` for small-screen issues, or `polish` for a final pass.
- **Review:** Use `critique` for design feedback and `audit` for technical checks such as accessibility and responsive behavior. Verify the rendered change at the viewport sizes it supports.
- **Maintain the design system:** Reuse existing tokens and components. Use `document` to record established design rules and `extract` to turn repeated patterns into shared components or styles.

## Figma design reference

- **Design file:** [Porto — Casa do Código Aberto](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ), in the OBG team. File key: `Hl3qN1BFjUgASgUlKnFDgJ`.
- **Start here:** [Test walkthrough](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=3-238). The two prototype entry points are [Administration](https://www.figma.com/proto/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-4) and [Member area](https://www.figma.com/proto/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-2773).
- Treat the file as a reference for UI, interaction, and copy, not a production specification. Checkout, automated billing, switching between communities, and the full member portal illustrate the product direction, not MVP commitments. The prototype uses prefilled fictional data and does not send emails, process payments, or connect to external services. The [roadmap](docs/roadmap.md) defines what to implement.

### Prototype context

- **Shared scenario:** The fictional community is **Casa do Código Aberto** and the member is **Ana Lima**. Keep names, prices, and entitlements consistent: **Comunidade** costs **R$ 29,00/month** and includes **Fórum Discourse**; **Oficina** costs **R$ 59,00/month** and also includes **Laboratório de Git**. Both plans renew monthly. Authentication proves identity; an active plan or a manual grant determines access to a resource.
- **Administration (desktop-first):** Keep the selected community visible even while editing. The sidebar includes the community selector, **Visão geral**, **Membros**, **Planos e recursos**, **Pagamentos**, and **Configurações**. Community creation collects name, address, and branding and leads to an empty state. Overview metrics open the matching filtered lists. Members can be found by name or email and filtered by plan and subscription status; Ana's detail shows her plan, groups, recent payments, and effective access. Label manual permissions **Concessão manual**.
- **Resource rules and billing:** Organize the access matrix by resource and plan. Resource setup collects name, type, and destination; review who gains or loses access before saving. Explain why Ana can use the forum and what unlocks the course. Filter charges by period and status; show member, amount, due date, and status in the list, and history, reference, and a member link in the detail. Pair **Aguardando pagamento**, **Pago**, and **Falhou** with distinct icons. Community settings show a login preview for changes to the name, logo, and primary color, with save confirmation and recoverable errors.
- **Member area (mobile-first):** Use the community brand and organize signed-in navigation around **Início**, **Assinatura**, and **Conta**. Cover sign-in, registration, recovery, inline errors, and recovery confirmation. Show the community and originating destination when sign-in begins in a connected resource; return Ana to the forum when authorized. Show the no-subscription first visit, the current plan, **Entrar no fórum** for an included forum, and **Incluído no plano Oficina** / **Ver plano Oficina** for the locked course.
- **Subscription and account:** Compare resources, monthly prices, and renewal. Checkout shows community, plan, amount due today, billing frequency, and payment method, with a price-specific action such as **Pagar R$ 59,00**. Cover processing, failure and retry, and confirmation with course access. **Minha assinatura** shows status, next charge, masked payment method, and receipts; a failure identifies the affected invoice and offers a payment-method update and retry. **Minha conta** separates personal identity from community subscriptions and offers profile editing, password changes, and sign-out.
- **End-to-end walkthrough:** In **Planos e recursos**, associate **Laboratório de Git** with **Oficina**, review the impact, save, and continue as Ana. She arrives from the course, creates an account, chooses Oficina, and pays **R$ 59,00** in the simulation. Follow **PT-1042** from processing to confirmation, open the course, find the receipt in **Minha assinatura**, and open the same charge marked **Pago** in the admin panel.
- **Visual and responsive direction:** Interface copy is Brazilian Portuguese; repository documentation stays in English. The prototype pairs petroleum blue and ivory with sans-serif typography and replaceable community logos and accent colors. Keep dense tables for desktop administration, and use short resource and billing cards on mobile. Check the desktop and mobile versions of the matrix, checkout, and member area. Preserve persistent field labels, accessible contrast, visible keyboard focus, and text or icon cues that do not rely on color alone.

### Figma MCP workflow

For white-label work, start with the [member appearance requirements](docs/design-system.md#member-appearance-requirements), the [appearance editor](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-2379), and the [published member theme](https://www.figma.com/proto/Hl3qN1BFjUgASgUlKnFDgJ?node-id=8-1437). Logo, colors, and heading/body fonts are configurable through both community administration and its API. Keep draft changes private until publication and keep the Porto admin interface unthemed.

Use the official Figma MCP to inspect the relevant prototype frames before implementing, reviewing, or syncing UI against this reference. Use the existing file unless the task explicitly calls for a different destination. Figma MCP is a design tool here; it is separate from the possible future MCP authorization use case described in [architecture](docs/architecture.md).

1. Extract the file key and target node ID from the Figma URL (for example, `3-238` becomes `3:238`). Start a `create_session` for the task before the first file read or edit, then reuse its returned `sessionId` on eligible calls for that task.
2. For Figma-to-code, load `figma-design-to-code` before `get_design_context`; use `get_metadata` to locate frames and `get_screenshot` to verify layout and states. Adapt the reference to Porto's existing components and tokens rather than copying generated code verbatim.
3. For canvas edits, load `figma-use` before `use_figma` and follow the applicable companion skill, such as `figma-generate-design` for composed screens. Search for existing design-system assets before creating replacements. If local Figma skills are unavailable, use the MCP skill resources at `skill://figma/<skill-name>/SKILL.md`. Edit the file only when the task calls for a Figma change.
4. Verify the changed frames and prototype connections, and link the relevant nodes in the handoff. If MCP access is unavailable, report what could not be verified; do not claim to have inspected or updated the file.
