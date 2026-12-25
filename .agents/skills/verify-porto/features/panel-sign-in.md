# Sign in to the panel

An administrator signs in with a password and a second factor. The first visit sets the second factor up. Nobody else enters the panel.

## Sub-features

- `panel-setup` sets up the authenticator on the first visit.
- `panel-second-factor` asks for a code on later visits.
- `panel-refused` closes the panel to members.

## How to get to it (user POV)

- Open `/admin`, or any page under it, while signed out.

## Driving it with pnpm verify

Preconditions:

- A new run.

- **First visit.** Sign in as the owner. Run `pnpm verify sign-in`. The page is `/admin` with the heading `Visão geral`.
- **Setup steps.** Read the overview. Run `pnpm verify expect "Configure sua comunidade"` and `pnpm verify shot panel-overview`. The four setup steps appear.
- **Sign out.** Choose `Sair`. Run `pnpm verify click button Sair`. The sign-in page appears.
- **Second visit.** Sign in again. Run `pnpm verify sign-in /admin/members`. After the code, the page is `/admin/members`.
- **No destination.** `/sso/sign-in` opened on its own, signed out, becomes `/sso/sign-in?return_to=%2Faccount` and shows the form. There is no way to register: accounts come from invitations.
- **Member refused.** After [Invite a person](./invitations.md), run `pnpm verify sign-in /account --as ana`, `pnpm verify open /admin --as ana`, and `pnpm verify shot panel-refused --as ana`. The heading is `Você não tem acesso à administração`. Leave Ana signed out for the next recipes: `pnpm verify open /account --as ana` and `pnpm verify click button Sair --as ana`.

## Gotchas

- The run uses Next's development server. Its badge is hidden, so an uncaught error shows as a `PAGE ERROR` line, not as an overlay.
- `sign-in` handles the setup and code screens itself. To prove a change to those screens, use `open /admin`, `fill`, and `see` instead.
- Porto accepts each code once, so a second sign-in can wait up to 60 seconds.
- `sign-in` says `already signed in` when the session is still open: it then proves nothing about signing in.
