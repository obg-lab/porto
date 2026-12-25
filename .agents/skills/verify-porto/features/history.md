# History

An administrator sees sign-ins and changes in plain words, newest first, and filters them by person, event, or result.

## Sub-features

- `history-person` lists what one person did or received.
- `history-filter` narrows by category, event, and result.

## How to get to it (user POV)

- Choose **Histórico** in the sidebar.
- Read **Eventos recentes** in a person's page.

## Driving it with pnpm verify

Preconditions:

- Ana's account exists, from [Invite a person](./invitations.md). For more events, run [Give and remove access](./member-access.md) first.

- **Open.** Run `pnpm verify click link Histórico`. The heading is `Histórico`.
- **By person.** Run `pnpm verify fill "Pessoa (nome ou e-mail)" @ana.email`, `pnpm verify press Enter`, `pnpm verify expect "Pessoa: Ana Lima"`, `pnpm verify expect "Ana Lima aceitou o convite"`, and `pnpm verify shot history-person`.
- **By category.** Run `pnpm verify choose Categoria "Entradas e saídas"`, `pnpm verify click button Filtrar`, `pnpm verify gone "Ana Lima aceitou o convite"`, and `pnpm verify shot history-filtered`.
- **On a phone.** Below 640 px only the person field shows. `Mais filtros` opens the others and counts the ones in use; the member list works the same way.

## Gotchas

- `press Enter` acts on the focused field. Run it right after `fill`.
- Use this screen as the second view of other features, not as the only proof of them.
