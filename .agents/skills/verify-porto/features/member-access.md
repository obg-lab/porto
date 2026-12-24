# Give and remove access

An administrator puts a member in a group that includes a resource. Porto shows who gains or loses access before saving, and the connected application follows the change.

## Sub-features

- `group-include` includes a resource in a group.
- `access-give` gives access after an impact review.
- `access-effect` opens the protected page in the application.
- `access-remove` ends the access and the application's session.

## How to get to it (user POV)

- Use the table in **Grupos e recursos** to include a resource in a group.
- Open a person in **Membros** and use **Adicionar ao grupo** or **Remover**.

## Driving it with pnpm verify

Preconditions:

- Ana's account exists, from [Invite a person](./invitations.md).
- `Laboratório de Git` and `Fórum Discourse` exist and are connected, from [Connect an application](./applications.md).

- **Group.** Run `pnpm verify open /admin/access/groups/new`, `pnpm verify fill Nome Oficina`, `pnpm verify click button "Criar grupo de membros"`, and `pnpm verify expect "Grupo de membros criado."`.
- **Include the resource.** Run `pnpm verify click button "Não incluído: Laboratório de Git no grupo Oficina"`, `pnpm verify click button "Salvar concessão" --in "region:Revisar impacto"`, and `pnpm verify expect "Mudança salva"`.
- **Denied before.** Run `pnpm verify open @app.home --as ana`, `pnpm verify click link Entrar --as ana`, `pnpm verify fill E-mail @ana.email --as ana`, `pnpm verify fill Senha @ana.password --as ana`, `pnpm verify click button Entrar --as ana`, `pnpm verify click link "Área protegida" --as ana`, `pnpm verify expect "Acesso negado" --as ana`, and `pnpm verify shot access-denied --as ana`.
- **Reason.** Run `pnpm verify open /admin/members`, `pnpm verify click link "Ana Lima"`, `pnpm verify expect Bloqueado --in "row:Laboratório de Git"`, and `pnpm verify shot access-blocked`. The row says what unlocks it.
- **Review and give.** Run `pnpm verify choose "Adicionar ao grupo" Oficina`, `pnpm verify click button "Revisar impacto"`, `pnpm verify expect "1 pessoa ganha acesso"`, `pnpm verify click button "Dar acesso a Ana Lima" --in "region:Revisar impacto"`, `pnpm verify expect Liberado --in "row:Laboratório de Git"`, and `pnpm verify shot access-given`.
- **Allowed.** Run `pnpm verify open @app.home --as ana`, `pnpm verify click link Entrar --as ana`, `pnpm verify click link "Área protegida" --as ana`, `pnpm verify expect "Conteúdo exclusivo." --as ana`, and `pnpm verify shot access-allowed --as ana`.
- **Remove.** Run `pnpm verify click button "Remover do grupo Oficina"`, `pnpm verify click button "Remover acesso de Ana Lima" --in "region:Revisar impacto"`, and `pnpm verify expect "Mudança salva"`.
- **Ended in the application.** Run `pnpm verify open @app.protected --as ana`, `pnpm verify expect "Acesso negado" --as ana`, and `pnpm verify shot access-removed --as ana`. Ana did not sign out: Porto told the application.

## Gotchas

- `Liberado` in the panel is not enough. The proof is the page inside the application.
- The application learns about new access only at the next sign-in, so choose `Entrar` again. With a Porto session open, it asks for no password.
- If Ana already has a Porto session, `Entrar` returns straight to the application and the form commands fail. Skip them.
- The `Denied before` step also asks for a disabled application to be enabled again.
