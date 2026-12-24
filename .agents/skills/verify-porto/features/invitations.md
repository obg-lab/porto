# Invite a person

An administrator invites someone by email. The person opens the link, chooses a name and password, and gets an account without access to any resource.

## Sub-features

- `invite-send` sends the link and lists the invitation as pending.
- `invite-accept` creates the account.
- `invite-once` refuses a used link.

## How to get to it (user POV)

- Choose **Adicionar pessoa** in **Membros**.
- Follow **Adicionar um membro** in the overview's setup steps.
- The invited person opens the link in the email.

## Driving it with pnpm verify

Preconditions:

- The owner is signed in: `pnpm verify sign-in /admin/members`.

- **Open the form.** Run `pnpm verify open /admin/members` and `pnpm verify click link "Adicionar pessoa"`. The heading is `Adicionar pessoa`.
- **Send.** Run `pnpm verify fill E-mail @ana.email` and `pnpm verify click button "Enviar convite"`. The page is `/admin/members/invitations`.
- **Pending.** Run `pnpm verify expect Pendente --in "row:ana@example.test"` and `pnpm verify shot invitation-pending`. The row says `Pendente` and `Enviado`.
- **Message.** Run `pnpm verify mail @ana.email`. It prints `invitation`.
- **Accept.** Run `pnpm verify open-mail @ana.email invitation --as ana`, `pnpm verify fill Nome "Ana Lima" --as ana`, `pnpm verify fill Senha @ana.password --as ana`, and `pnpm verify click button "Criar minha conta" --as ana`. Then `pnpm verify expect "Sua conta está pronta" --as ana` and `pnpm verify shot invitation-accepted --as ana`.
- **Used link.** Run `pnpm verify open-mail @ana.email invitation --as ana` and `pnpm verify expect "Este link não vale mais." --as ana`.
- **Second view.** Run `pnpm verify open /admin/members` and `pnpm verify expect "Ana Lima"`. Ana is in the list.

## Gotchas

- `Convite enviado.` is a notice that shows once. The pending row is the lasting proof.
- Opening the link changes nothing until the person confirms.
- Accepting does not sign the person in.
