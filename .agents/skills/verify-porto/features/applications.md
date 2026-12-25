# Connect an application

An owner creates a resource, registers the application that uses it, and copies its secret once. Disabling the application stops new sign-ins.

## Sub-features

- `resource-create` adds something that access can be given to.
- `app-register` registers the application and shows its secret once.
- `app-disable` stops sign-ins until it is enabled again.

## How to get to it (user POV)

- Choose **Criar recurso** in **Grupos e recursos**, and **Registrar aplicativo** in **Aplicativos**.
- Follow the overview's setup steps.

## Driving it with pnpm verify

Preconditions:

- The owner is signed in: `pnpm verify sign-in`.

- **Resource.** Run `pnpm verify open /admin/access/resources/new`, `pnpm verify fill Nome "Laboratório de Git"`, `pnpm verify fill Identificador lab-git`, `pnpm verify fill "Endereço (opcional)" @app.protected`, and `pnpm verify click button "Criar recurso"`. Then `pnpm verify expect "Recurso criado."`.
- **Register.** Run `pnpm verify open /admin/apps/new`, `pnpm verify fill Nome "Fórum Discourse"`, `pnpm verify fill "Endereços de retorno" @app.redirect`, `pnpm verify fill "Endereço que recebe o aviso de saída" @app.logout`, `pnpm verify check "Laboratório de Git" --loose`, and `pnpm verify click button "Registrar aplicativo"`.
- **Secret, once.** Run `pnpm verify expect "Guarde o segredo agora"`, then `pnpm verify connect-app lab-git`, which copies the ID and secret into the sample application. Run `pnpm verify click button "Já guardei, ocultar o segredo"` and `pnpm verify gone "Guarde o segredo agora"`.
- **Listed.** Run `pnpm verify open /admin/apps`, `pnpm verify expect "Fórum Discourse"`, and `pnpm verify shot app-registered`.
- **Sign-in works.** Run `pnpm verify open @app.home --as visitor` and `pnpm verify click link Entrar --as visitor`. The page is `/sso/sign-in`.
- **Disable.** Run `pnpm verify click link "Fórum Discourse"`, `pnpm verify click button "Desativar aplicativo"`, `pnpm verify click button Desativar --in "alertdialog:"`, `pnpm verify expect "Reativar aplicativo"`, and `pnpm verify shot app-disabled`.
- **Refused.** Run `pnpm verify open @app.home --as visitor`, `pnpm verify click link Entrar --as visitor`, and `pnpm verify expect invalid_request --as visitor`. No sign-in page appears.
- **Enable.** Run `pnpm verify click button "Reativar aplicativo"` and `pnpm verify expect "Desativar aplicativo"`.

## Gotchas

- Do not take a `shot` while the secret is on screen.
- `connect-app` works only while `Guarde o segredo agora` is open.
- The refusal is plain JSON, not a page in Portuguese. That was the behavior on 2026-12-24; update this recipe if it improves.
- The run has one sample application. Its addresses are the only ones that this Porto accepts for sign-out notices.
