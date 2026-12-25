# Porto verification map

This directory is the maintained source for verifying what people can do in Porto. Read this index before driving, then follow the feature's file.

## Baseline preconditions

- `pnpm verify launch`, then `pnpm verify doctor` prints `ready to drive`.
- A new run has one owner without a second factor, one unconnected sample application, and nothing else.
- Recipes in one run follow the order below, because later ones use what earlier ones create. **Preconditions** says which.
- Never drive an instance that this verification did not launch.

## Driving conventions

- Commands are literal. Quoted names are the Portuguese text on screen.
- `--as ana` is the member's browser. Without it, a command runs in the owner's.
- To type a second password for Ana, use a made-up name such as `@ana-second.password`. `sign-in --as ana` keeps using `@ana.password`, so fill the form by hand after changing it.

## Proof and skip reporting

- Keep a `shot` of the action and of the result, and confirm the change in a second view.
- Name the feature ID and entry point with each proof.
- Report a path that could not be reached, with the command and the missing precondition. Do not count it as verified through another path.

## Features

1. [Sign in to the panel](./panel-sign-in.md): password, second factor, and refusal of members.
2. [Invite a person](./invitations.md): send, accept, and reuse of a link.
3. [Connect an application](./applications.md): resource, registration, secret, disabling.
4. [Give and remove access](./member-access.md): groups, impact review, and the effect inside the application.
5. [Member account](./member-account.md): password change and recovery.
6. [History](./history.md): who did what, by person.

Not mapped yet: manual grants, second factor replacement and reset, email verification, and MCP applications. `tests/e2e` covers them.
