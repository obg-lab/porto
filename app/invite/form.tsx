"use client";

import { useActionState, useState } from "react";
import type { AcceptState } from "../sso/_lib/account-steps";
import { ErrorSummary, problemsOf } from "../sso/_components/error-summary";
import { PasswordField, TextField } from "../sso/_components/fields";
import { InvalidLink, Outcome, RemoveTokenFromAddress } from "../sso/_components/link-page";
import styles from "../sso/mfa/_components/mfa.module.css";
import { acceptInvitation } from "./actions";

export function AcceptInvitation({ invitation }: { invitation?: { token: string; email: string; community: string } }) {
  const [state, submit, pending] = useActionState<AcceptState, FormData>(acceptInvitation, { status: "idle" });
  const [name, setName] = useState("");
  const errors = state.status === "errors" ? state.errors : {};
  let content;
  if (state.status === "done") {
    content = (
      <Outcome title="Sua conta está pronta">
        <p>A comunidade define o que você pode acessar.</p>
        <p>Para entrar, abra o aplicativo que você quer usar e informe seu e-mail e a senha que acabou de criar.</p>
      </Outcome>
    );
  } else if (!invitation || state.status === "invalid") {
    content = <InvalidLink><p>Peça um novo convite à administração da comunidade.</p></InvalidLink>;
  } else {
    content = (
      <>
        <p className={styles.intro}>Você recebeu um convite para <strong>{invitation.community}</strong>. Crie sua conta para participar.</p>
        <form action={submit} className={styles.form} noValidate>
          <ErrorSummary problems={problemsOf(state)} attempt={state} />
          <input type="hidden" name="token" value={invitation.token} />
          <TextField name="email" label="E-mail" type="email" autoComplete="username" value={invitation.email} readOnly />
          <TextField name="name" label="Nome" autoComplete="name" maxLength={100} required value={name}
            onChange={(event) => setName(event.target.value)} error={errors.name} />
          <PasswordField name="password" label="Senha" autoComplete="new-password" hint="Use de 12 a 128 caracteres."
            error={errors.password} />
          <button className={styles.primary} type="submit" disabled={pending}>{pending ? "Criando conta…" : "Criar minha conta"}</button>
        </form>
      </>
    );
  }
  return <><RemoveTokenFromAddress after={state} />{content}</>;
}
