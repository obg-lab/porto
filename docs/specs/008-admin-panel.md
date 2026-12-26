# Spec 008 — Administration panel

**Status:** Done; closed on 2026-12-25. Approved on 2026-12-23. Implemented and accepted on localhost on 2026-12-24, including invitations and the link to the member area from [Spec 005](005-member-accounts.md). End-to-end tests in Chromium cover criterion 1 on an empty installation, at 1440 px and again at 360 px with only the keyboard, and automated accessibility checks on each screen. Page hydration and the lists' second pages were also checked on `azion dev`. Not verified on Azion with remote Turso ([#4](https://github.com/obg-lab/porto/issues/4)), or with a screen reader or other browsers ([#6](https://github.com/obg-lab/porto/issues/6)). [#2](https://github.com/obg-lab/porto/issues/2) lists two small improvements. Compared with the Figma administration frames on 2026-12-23; see [Prototype differences](#prototype-differences).

An owner runs their community without using an API client. This spec defines screens and browser access. Business rules stay in the specs it links to.

## Who uses it

An owner or community administrator, usually on a desktop, between other tasks. They arrive with a concrete question: "Ana paid; how do I let her in?" or "Why can't Ana open the lab?" The main job is to **give a member access and see that it worked**. The design should favor scanning, predictable actions, and plain explanations over decoration.

## Scope

- Sign-in to the panel, navigation, and the screens below.
- Interface for Specs 001, 004, 006, 007, and 009, and for the invitations of [Spec 005](005-member-accounts.md).

Out of scope: plans, payments, more than one community, community creation, white-label settings, charts, bulk actions, and a member portal.

## Browser access

- **Same sign-in as members.** The panel uses the Porto browser session from [Spec 002](002-federated-sign-in.md). There is no separate administrator account or cookie.
- **Direct sign-in.** The sign-in page now works only when an application starts it. Add a direct mode that returns to an internal path from a fixed list: `/admin` or `/account`, with their subpaths. Reject any other destination. Opened with no destination and no application, the page leads to `/account`.
- **Every request** reads the current role from the database and checks the second factor from [Spec 009](009-multi-factor-authentication.md). A layout or hidden button is not an authorization check.
- **Session age.** A panel request more than 12 hours after sign-in requires signing in again, although the Porto session lasts longer for connected applications.
- **Not an administrator.** Show "Você não tem acesso à administração" with a sign-out action. Do not redirect in a loop.
- Initial reads use server-only queries. Changes use Server Actions, which call the same use cases as the REST API. The browser never calls the REST API or receives an administrative bearer token.
- Do not cache panel responses in shared caches.

## Navigation

The sidebar shows the community name as text, since there is only one, then:

| Item | Path | Content |
| --- | --- | --- |
| **Visão geral** | `/admin` | Next steps and items that need attention |
| **Membros** | `/admin/members` | Accounts, invitations, and member detail |
| **Grupos e recursos** | `/admin/access` | Member groups, resources, and the access matrix |
| **Aplicativos** | `/admin/apps` | OIDC clients |
| **Histórico** | `/admin/history` | Events |

"Grupos e recursos" replaces the prototype's "Planos e recursos". "Pagamentos" and "Configurações" are not shown, not even disabled.

The community name comes from `PORTO_COMMUNITY_NAME` until white-label adds an editable setting.

## Screens

### Visão geral

For a new installation, show the real remaining steps: create a resource, connect an application, add a member, and give access. Mark each as done from actual data. After that, show accounts without any access, failed sign-out notices in the last 7 days, and pending invitations. Each count opens the matching filtered list. Omit an item with nothing to act on.

### Membros

- **List:** name, email, administrative role, member groups, and MFA status. Search by name or email. Filter by role, member group, and resource. Keep search and filters in the URL.
- **Detail:** profile, member groups, **Acessos efetivos**, recent events, and account actions.
- **Acessos efetivos** lists every resource with "Liberado" or "Bloqueado" and the reason: "Grupo Oficina" or "Concessão manual". When blocked, say what would unlock it, such as "Requer o grupo Oficina ou uma concessão manual".
- **Conceder acesso manual** opens a form with the resource, then the review. State that it does not change the member's groups.
- **Adding a person:** the panel sends an invitation ([Spec 005](005-member-accounts.md)). Only when email is not configured, the form asks for a temporary password that the administrator must share, because otherwise that installation could not add anyone. The page says what the operator must configure.

### Grupos e recursos

- A matrix with resources as rows and member groups as columns shows which groups have a grant. Cells say "Incluído" or "Não incluído" with an icon, not only color. Show each resource's destination below its name.
- Changing a cell opens the review below. Direct grants appear as a count that links to the filtered member list.
- Resources and groups have create, rename, and delete forms. When deletion returns `in_use`, list what must be removed first.

### Aplicativos

- **List:** name, status, linked resources, and last sign-in.
- **Register and edit:** name, return URLs, sign-out URLs, scopes, and linked resources. Show field errors next to the field, including a sign-out URL that the operator has not allowed.
- **What this app receives:** list the exact claims in plain language, for example "Este aplicativo recebe: identificador, nome e acesso a Laboratório de Git". State that **the application decides whether to open the content**, and that Porto cannot block content in an application that ignores this information.
- **Secret:** show it once with a copy action and the warning that it cannot be shown again. Replacing it first explains that the application stops signing people in until it is updated.
- **Disable and delete:** disable is the main action. Deletion requires typing the application's name.

### Histórico

A table of time, event, person, application, and result, with the Spec 007 filters in the URL. Describe events in words, such as "Ana Lima entrou em Laboratório de Git". Show local time and the exact UTC time on request. Show "Conta excluída" when the name no longer exists.

## Reviewing a change in access

Any change that gives or removes access follows the same steps:

1. The administrator chooses the change.
2. **Revisar impacto** shows how many people gain and how many lose access, side by side, with their names, using the Spec 004 preview. If no one is affected, say so.
3. The confirm button states the action: "Dar acesso a 3 pessoas" or "Remover acesso de Ana Lima".
4. The result confirms what was saved. For a removal, add that open sessions in the application may take up to 60 minutes to end.

If the data changed after the review, save the requested change and show the actual result.

## Prototype differences

Use the frames for layout, tone, and components. This spec decides content and behavior.

| Frame | Use | Change for the MVP |
| --- | --- | --- |
| [Visão geral](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-4) | Page structure and cards that open filtered lists | Replace subscription and payment numbers with the items above |
| [Matriz](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-106) and [mobile version](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-3931) | Resources as rows; one card per resource on mobile | Columns are member groups, without prices |
| [Associar recurso](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-385), [Revisar impacto](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-441) | The full review sequence | "Grupo" instead of "plano"; name the people affected |
| [Membros](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-499) | Search, filters, result count, and "Limpar filtros" | Replace plan and subscription status with group, role, and resource |
| [Detalhe do membro](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-826), [Conceder acesso manual](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-1238) | Effective access with a status and a reason | Remove the plan and payments; add groups and recent events |

- **Not used:** Pagamentos, community selection and creation, Configurações, and appearance. "Ambiente de teste" and the date in the footer belong to the prototype.
- **"Abrir área do membro"** links to `/account`.
- **No frames exist** for Aplicativos, Histórico, adding a person, managing member groups, the second factor, or access denied. Design them with the `impeccable` skill, from the same components, before building each one.
- **Visual reference:** Manrope for headings, Inter for text, `#123D43` as the main color, `#D9F58D` as the accent, and `#F6F5EF` as the background. Labels in the frames are small; check their size and contrast against WCAG AA rather than copying them.

## Implementation decisions

- **Visão geral** shows the setup steps until all four are done, and accounts without access only after that. "Dar acesso a um recurso" is done when some account has access, not when a grant exists. The count of accounts without access includes administrators.
- Below 640 px, the member list and the history show the search field first and keep the other filters behind "Mais filtros", which counts the ones in use. An error in one of them opens the group.
- The member list also filters by "Concessão manual de" and "Acesso", because the counts link to those lists. The REST API does not accept these two filters.
- Linking a resource to an application has no review; unlinking one does, and lists up to 100 people. A `community_admin` is told that owners may be affected, not who they are.
- Administrators see the sign-out addresses that the operator allowed. Addresses with credentials or a query are hidden.
- "Last sign-in" is limited to the events that administrator can see and to the retention period.
- A destination with percent-encoded characters in its path is rejected, not repaired.
- Panel elements keep a keyed `Fragment` around streamed content. Without it, the React version in Next 16.0.10 sometimes rebuilt the whole page while loading; `tests/e2e/admin-streaming.test.ts` reproduces this.

## States

Every list and form defines these states:

| State | Behavior |
| --- | --- |
| Loading | Keep the layout stable. Do not block the navigation. |
| Empty, first use | Say what the item is for and offer the action to create one. |
| Empty, filtered | Say that nothing matches and offer to clear the filters. |
| Invalid input | Keep typed values, show the error by the field, and move focus to the first one. |
| Conflict | Explain what changed and offer to reload. |
| Permission lost | Replace the content with the access message. |
| Session expired | Sign in again and return to the same page. Unsaved input is lost; say so. |
| Server error | Say that nothing was saved if that is certain, and include the request ID. |

## Layout and accessibility

- Desktop first. At 1024 px and wider, show the sidebar and full tables. Below that, collapse the navigation. Below 640 px, show tables as labeled rows and the matrix as one resource at a time. No task is desktop-only.
- Meet WCAG 2.2 AA. Support keyboard use for all actions, visible focus, persistent labels, real table headers, and status messages announced by screen readers. Dialogs return focus to the control that opened them.
- Follow the [design direction](../design-system.md) and the prototype's petroleum blue, ivory, and sans-serif type. The panel does not use the community's theme.
- Interface copy is in Brazilian Portuguese. Use "papel administrativo" and "grupo de membros" in full where both appear.
- Plan for 1 to 5,000 accounts, 50 member groups, 50 resources, 20 applications, and names of 100 characters.

The sign-in page already uses `@ui-sdk/react`. Confirm that it covers the panel's tables, dialogs, and forms at the start of implementation, record the choice in the design direction, and use the `impeccable` and `ui-sdk` skills required by `AGENTS.md`.

## Delivery order

1. Direct sign-in, access checks, navigation, and the member list and detail.
2. Member groups, resources, grants, and the change review. This completes the main job.
3. Applications.
4. History and Visão geral.

## Acceptance criteria

1. Starting from an empty installation, an owner uses only the panel to create a resource, connect an application, add a member, and give access. The member then opens the protected content.
2. From the member detail, an administrator can tell why a member has or lacks access to each resource.
3. A signed-in member, a demoted administrator, and an administrator without MFA cannot read panel data or run a Server Action, including by sending the request directly.
4. A `community_admin` sees no owner data in lists, searches, counts, previews, or history.
5. The sign-in destination cannot be used to redirect outside Porto.
6. A client secret appears once and is not in the page after reloading or going back.
7. Criteria 1 and 2 can be completed with only a keyboard, and at 360 px wide.

## Tests

- **Unit:** event descriptions, reasons, and return-path validation.
- **Integration:** each Server Action rejects every unauthorized role and session state; owner data is hidden from a `community_admin`.
- **End to end:** criterion 1, removal of access, and secret replacement. Include automated accessibility checks on each screen.
- **Rendered review:** check each screen at 360, 768, 1024, and 1440 px in the states above.
