"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { RecoveryState } from "../_lib/account-steps";
import { ErrorSummary, problemsOf } from "../_components/error-summary";
import { TextField } from "../_components/fields";
import { Outcome } from "../_components/link-page";
import styles from "../mfa/_components/mfa.module.css";
import { requestRecovery } from "./actions";

type Props = { query?: string; returnTo?: string; back?: string };

function Request({ query, returnTo, back, email, onEmail, onAgain }: Props & {
  email: string; onEmail: (email: string) => void; onAgain: () => void;
}) {
  const [state, submit, pending] = useActionState<RecoveryState, FormData>(requestRecovery, { status: "idle" });
  // The last answer's error does not apply to what is being sent now.
  const errors = !pending && state.status === "errors" ? state.errors : {};
  const backLink = back ? <a className={styles.textLink} href={back}>Voltar para entrar</a> : null;
  if (state.status === "sent") {
    return (
      <Outcome title="Confira seu e-mail">
        <p>Se houver uma conta com este e-mail, enviaremos um link.</p>
        {backLink}
        <button type="button" className={styles.link} onClick={onAgain}>Pedir outro link</button>
      </Outcome>
    );
  }
  return (
    <>
      <p className={styles.intro}>Informe o e-mail da sua conta para receber o link de recuperação.</p>
      <form action={submit} className={styles.form} noValidate>
        {pending ? null : <ErrorSummary problems={problemsOf(state)} attempt={state} />}
        {query ? <input type="hidden" name="oauth_query" value={query} /> : null}
        {returnTo ? <input type="hidden" name="return_to" value={returnTo} /> : null}
        <TextField name="email" label="E-mail" type="email" autoComplete="username" maxLength={254} required
          value={email} onChange={(event) => onEmail(event.target.value)} readOnly={pending}
          error={errors.email} />
        <button className={styles.primary} type="submit" disabled={pending}>{pending ? "Enviando…" : "Enviar link por e-mail"}</button>
        {/* Always present, so that the message is announced when it appears. */}
        <p role="status" className={styles.status}>{pending ? "Isso leva alguns segundos. Não feche a página." : ""}</p>
        {backLink}
      </form>
    </>
  );
}

export function RecoveryForm(props: Props) {
  const [email, setEmail] = useState("");
  // A new round starts the form over, keeping the address.
  const [round, setRound] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => { if (round) container.current?.querySelector<HTMLInputElement>("input[type=email]")?.focus(); }, [round]);
  return (
    <div ref={container}>
      <Request key={round} {...props} email={email} onEmail={setEmail} onAgain={() => setRound(round + 1)} />
    </div>
  );
}
