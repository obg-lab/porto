"use client";

import { useActionState } from "react";
import type { ResetState } from "../sso/_lib/account-steps";
import { ErrorSummary, problemsOf } from "../sso/_components/error-summary";
import { PasswordField, TextField } from "../sso/_components/fields";
import { InvalidLink, Outcome, RemoveTokenFromAddress } from "../sso/_components/link-page";
import styles from "../sso/mfa/_components/mfa.module.css";
import { resetPassword } from "./actions";

export function ResetPassword({ link }: { link?: { token: string; email: string } }) {
  const [state, submit, pending] = useActionState<ResetState, FormData>(resetPassword, { status: "idle" });
  let content;
  if (state.status === "done") {
    content = (
      <Outcome title="Senha alterada">
        <p>As outras sessões desta conta foram encerradas. Use a nova senha para entrar.</p>
        {/* A full navigation, so nothing from this page stays. */}
        {state.redirectTo
          ? <a className={styles.primary} href={state.redirectTo}>Continuar para entrar</a>
          : <p>Para entrar, abra o aplicativo que você quer usar.</p>}
      </Outcome>
    );
  } else if (!link || state.status === "invalid") {
    content = (
      <InvalidLink>
        <p>Peça um novo link de recuperação.</p>
        <a className={styles.textLink} href="/sso/recovery?return_to=%2Faccount">Pedir novo link</a>
      </InvalidLink>
    );
  } else {
    content = (
      <form action={submit} className={styles.form} noValidate>
        <ErrorSummary problems={problemsOf(state)} attempt={state} />
        <input type="hidden" name="token" value={link.token} />
        <TextField name="email" label="E-mail" type="email" autoComplete="username" value={link.email} readOnly />
        <PasswordField name="password" label="Nova senha" autoComplete="new-password" hint="Use de 12 a 128 caracteres."
          error={state.status === "errors" ? state.errors.password : undefined} />
        <button className={styles.primary} type="submit" disabled={pending}>{pending ? "Salvando…" : "Salvar nova senha"}</button>
      </form>
    );
  }
  return <><RemoveTokenFromAddress after={state} />{content}</>;
}
