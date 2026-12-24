"use client";

import { useActionState } from "react";
import type { ConfirmEmailState } from "../sso/_lib/account-steps";
import { ErrorSummary, problemsOf } from "../sso/_components/error-summary";
import { InvalidLink, Outcome, RemoveTokenFromAddress } from "../sso/_components/link-page";
import styles from "../sso/mfa/_components/mfa.module.css";
import { confirmEmail } from "./actions";

export function VerifyEmail({ link }: { link?: { token: string; email: string } }) {
  const [state, submit, pending] = useActionState<ConfirmEmailState, FormData>(confirmEmail, { status: "idle" });
  let content;
  if (state.status === "done") {
    content = (
      <Outcome title="E-mail confirmado">
        <a className={styles.textLink} href="/account">Ir para Minha conta</a>
      </Outcome>
    );
  } else if (!link || state.status === "invalid") {
    content = (
      <InvalidLink>
        <p>Entre em Minha conta para enviar um novo link de confirmação.</p>
        <a className={styles.textLink} href="/account">Ir para Minha conta</a>
      </InvalidLink>
    );
  } else {
    content = (
      <>
        <p className={styles.intro}>Confirme que <strong>{link.email}</strong> é o seu endereço.</p>
        <form action={submit} className={styles.form}>
          <ErrorSummary problems={problemsOf(state)} attempt={state} />
          <input type="hidden" name="token" value={link.token} />
          <button className={styles.primary} type="submit" disabled={pending}>{pending ? "Confirmando…" : "Confirmar e-mail"}</button>
        </form>
      </>
    );
  }
  return <><RemoveTokenFromAddress after={state} />{content}</>;
}
