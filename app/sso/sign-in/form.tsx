"use client";

import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl } from "@ui-sdk/react/password-input";
import { useActionState, useState } from "react";
import { signIn } from "./actions";
import styles from "./sign-in.module.css";

/** Signs in for an application (`query`) or directly to a path inside Porto (`returnTo`). */
export function SignInForm({ query, returnTo }: { query?: string; returnTo?: string }) {
  const [state, submit, pending] = useActionState(signIn, { error: "" });
  // Controlled, so that the address stays after an error. The password does not.
  const [email, setEmail] = useState("");
  const recovery = returnTo ? `return_to=${encodeURIComponent(returnTo)}` : query;
  return (
    <form action={submit} className={styles.form}>
      {returnTo
        ? <input type="hidden" name="return_to" value={returnTo} />
        : <input type="hidden" name="oauth_query" value={query} />}
      <Field name="email" className={styles.field}>
        <FieldLabel>E-mail</FieldLabel>
        <Input className={styles.control} type="email" autoComplete="username" maxLength={254} required
          value={email} onChange={(event) => setEmail(event.target.value)} />
      </Field>
      <Field name="password" className={styles.field}>
        <FieldLabel>Senha</FieldLabel>
        <PasswordInput className={styles.password} autoComplete="current-password" required>
          <PasswordInputControl className={styles.control} maxLength={128} />
        </PasswordInput>
      </Field>
      {/* A full navigation: the recovery page keeps the application's signed request. */}
      <a className={styles.forgot} href={`/sso/recovery?${recovery}`}>Esqueci minha senha</a>
      <p aria-live="polite" className={styles.error}>{state.error}</p>
      <Button className={styles.submit} type="submit" disabled={pending}>{pending ? "Entrando…" : "Entrar"}</Button>
    </form>
  );
}
