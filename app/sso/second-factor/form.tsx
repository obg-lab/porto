"use client";

import Link from "next/link";
import { useActionState } from "react";
import { CodeField } from "../mfa/_components/code-field";
import styles from "../mfa/_components/mfa.module.css";
import type { SecondStepState } from "../_lib/steps";
import { verifySecondFactor } from "./actions";

/** `intro` says what the code is for, until the password is needed again. `restart` is where to type the password again: a link for a direct sign-in, the application's name otherwise. */
export function SecondFactorForm({ intro, restart }: {
  intro: React.ReactNode; restart: { href: string } | { application: string };
}) {
  const [state, submit, pending] = useActionState<SecondStepState, FormData>(verifySecondFactor, { status: "idle" });
  if (state.status === "restart") {
    return (
      <div className={styles.stack} role="alert">
        <p>{state.message}</p>
        {"href" in restart
          ? <Link className={styles.primary} href={restart.href}>Entrar novamente</Link>
          : <p>Volte a <strong>{restart.application}</strong> e inicie o login novamente.</p>}
      </div>
    );
  }
  return (
    <>
      {intro}
      <form action={submit} className={styles.form} noValidate>
        <CodeField attempt={state} error={state.status === "error" ? state.message : undefined} autoFocus />
        <button className={styles.primary} type="submit" disabled={pending}>{pending ? "Confirmando…" : "Confirmar"}</button>
      </form>
    </>
  );
}
