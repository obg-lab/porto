# Design direction

Porto should feel dependable as infrastructure and welcoming as a community's front door. Use the language of portals, keys, and membership sparingly. Avoid literal illustrations of every metaphor and the look of a generic SaaS dashboard.

## Priorities

- **Sign-in:** A straightforward form, visible community branding, and clear loading, error, and account recovery states.
- **Admin:** Readable tables, predictable actions, and a clear distinction between roles, groups, and entitlements.
- **Accessibility:** Keyboard navigation, visible focus, adequate contrast, and messages that do not rely on color alone.
- **White-label:** Apply a community-managed theme to the complete member experience. Keep the Porto administration interface independent from that theme.

## Member appearance requirements

| Setting | Required behavior |
| --- | --- |
| Logo | An authorized community administrator can upload, replace, or remove the member logo. Provide an accessible name and a default mark when no valid logo is available. |
| Colors | The administrator can set primary, accent, and background colors. Use these as semantic theme tokens and derive readable foregrounds, focus indicators, and interactive states. Payment, error, and access states must remain distinguishable without color. |
| Fonts | The administrator can select heading and body font families independently from the supported font catalog. Provide fallbacks and preserve hierarchy, labels, and readable layouts if a font fails to load. |

- **Scope:** Use one published theme for Porto-hosted sign-in, registration, recovery, member home, plan selection, checkout, payment states, subscription, receipts, and account settings wherever those surfaces are available. Apply it on mobile and desktop, including when a resource initiates sign-in. Do not change the appearance of external tools or the admin panel.
- **Editor:** Provide appearance settings in community administration with previews of sign-in, member home, and checkout. Editing creates a draft; preview and discard do not affect members. Publish a valid draft explicitly, confirm success, and keep the previous published theme and the draft if publishing fails. Offer a way to restore the default theme.
- **Programmatic configuration:** Expose the same settings and lifecycle through an authenticated, community-scoped administrative REST resource. Authorized clients must be able to read the published theme and draft, update the draft (including the logo asset reference), validate it, publish it, and discard or reset it. Use structured values for assets, colors, and font IDs, not arbitrary CSS, HTML, or executable code. The admin UI and API use the same server-side rules and permissions; neither can modify another community's theme.
- **Validation and defaults:** Reject invalid colors, unsupported fonts or logo assets, and color combinations that do not meet WCAG AA contrast for the resulting text and controls. Validate asset type and size and handle SVG safely. Give specific feedback, retain the draft, and leave the published theme unchanged. Use the built-in Porto theme when no theme is published; fall back for missing assets or fonts.

### Acceptance criteria

1. An administrator can change the logo, all three colors, and both font roles, preview the draft, and publish it. Members do not see the draft; after publishing they see the same theme before and after sign-in on desktop and mobile.
2. An authorized API client can make the same update and publish it; the admin UI reads the result. An unauthorized client cannot read private drafts or change the theme.
3. Invalid values or a failed publish leave the live theme unchanged. Discarding a draft leaves the active theme intact. Restoring defaults takes effect only when published.
4. Switching themes does not change identity, access, subscription details, navigation, keyboard behavior, or the legibility of status messages.

See the [appearance editor](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-2379) and the [published member theme](https://www.figma.com/proto/Hl3qN1BFjUgASgUlKnFDgJ?node-id=8-1437). The prototype simulates the theme lifecycle using linked frames; it does not provide a live API or accept uploads.

## Component foundation

Decided on 2026-12-23, when the administration panel was started: `@ui-sdk/react`, already used by the sign-in page, supplies behavior where it has it. Checked against what [Spec 008](specs/008-admin-panel.md) needs:

| Need | Coverage |
| --- | --- |
| Forms | `Field`, `Input`, and `PasswordInput` connect labels, descriptions, and server errors. Used. |
| Dialogs | `AlertDialog` traps and returns focus. Used for destructive confirmations. |
| Tables | No component. The panel uses native tables that become labelled rows on narrow screens. |
| Selects in filters and forms | `Select` exists; the panel uses the native `<select>` so filters submit as a plain form and lists of 50 need no popup code. |

Styling is plain CSS scoped to the panel, with the tokens recorded in [DESIGN.md](../DESIGN.md). shadcn/ui and Radix UI are not used.

## References, not decisions

Evaluate shadcn/ui and Radix UI as component foundations and Tailwind CSS for styling. Look to Linear and Supabase for clarity and information density, Clerk for authentication UX, Discourse Admin for operational settings, and Stripe Dashboard for billing and event history. Add a charting library only when there is data to show and a question the chart can answer.

Open questions include the initial font catalog and logo limits, and whether to support dark mode or theme additional surfaces such as email. These requirements describe the appearance feature; they do not bring checkout or automated billing into the MVP.
