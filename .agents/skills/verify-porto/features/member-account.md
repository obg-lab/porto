# Member account

A person changes the password in **Minha conta**, or recovers it by email. Either way, the old password and the other sessions stop working.

## Sub-features

- `account-password` changes the password and keeps this browser signed in.
- `account-recover` sets a new password from an emailed link.
- `account-old-password` refuses the previous password.

## How to get to it (user POV)

- Open `/account`, or choose **Abrir área do membro** in the panel.
- Choose **Esqueci minha senha** on the sign-in page.

## Driving it with pnpm verify

Preconditions:

- Ana's account exists, from [Invite a person](./invitations.md), and still uses `@ana.password`.

- **Open.** Run `pnpm verify sign-in /account --as ana`. The heading is `Minha conta`.
- **Change.** Run `pnpm verify click button "Alterar senha" --as ana`, `pnpm verify fill "Senha atual" @ana.password --as ana`, `pnpm verify fill "Nova senha" @ana-second.password --as ana`, `pnpm verify click button "Salvar nova senha" --as ana`, `pnpm verify expect "Senha alterada. As outras sessões foram encerradas." --as ana`, and `pnpm verify shot account-changed --as ana --width 360`.
- **Ask for recovery.** Run `pnpm verify click button Sair --as ana`, `pnpm verify click link "Esqueci minha senha" --as ana`, `pnpm verify fill E-mail @ana.email --as ana`, `pnpm verify click button "Enviar link por e-mail" --as ana`, `pnpm verify expect "Se houver uma conta com este e-mail, enviaremos um link." --as ana`, and `pnpm verify shot recovery-sent --as ana`.
- **Messages.** Run `pnpm verify mail @ana.email`. It lists `password_changed` and `password_recovery`.
- **Reset.** Run `pnpm verify open-mail @ana.email password_recovery --as ana`, `pnpm verify fill "Nova senha" @ana-third.password --as ana`, `pnpm verify click button "Salvar nova senha" --as ana`, `pnpm verify expect "Senha alterada" --as ana`, and `pnpm verify shot recovery-done --as ana`.
- **Used link.** Run `pnpm verify open-mail @ana.email password_recovery --as ana` and `pnpm verify expect "Este link não vale mais." --as ana`.
- **Old password refused.** Run `pnpm verify open /account --as ana`, `pnpm verify fill E-mail @ana.email --as ana`, `pnpm verify fill Senha @ana-second.password --as ana`, `pnpm verify click button Entrar --as ana`, and `pnpm verify expect "E-mail ou senha incorretos." --as ana`.
- **New password.** Run `pnpm verify fill Senha @ana-third.password --as ana`, `pnpm verify click button Entrar --as ana`, and `pnpm verify expect "Minha conta" --as ana`.

## Gotchas

- Asking for recovery takes about 4 seconds for every address, by design.
- The same answer appears for an address without an account. Only `mail` tells them apart.
- Each account gets 3 recovery links per hour. Launch a new run instead of waiting.
