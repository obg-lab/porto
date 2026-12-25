"use client";

// The code from the authenticator app, or a recovery code instead. Posts as `code` or `recoveryCode`.
import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { useEffect, useRef, useState } from "react";
import styles from "./mfa.module.css";

/** `attempt` changes on each answer from the server, so the same error moves focus back again. */
export function CodeField({ error, attempt, autoFocus }: { error?: string; attempt: unknown; autoFocus?: boolean }) {
  const [recovery, setRecovery] = useState(false);
  const [value, setValue] = useState("");
  // The error belongs to what was typed when it arrived, not to the other kind of code.
  const [dismissed, setDismissed] = useState<unknown>();
  const input = useRef<HTMLInputElement>(null);
  const toggled = useRef(false);
  const shown = dismissed === attempt ? undefined : error;

  useEffect(() => {
    if (!error) return;
    input.current?.focus();
    input.current?.select();
  }, [error, attempt]);
  useEffect(() => {
    if (toggled.current) input.current?.focus();
  }, [recovery]);

  const name = recovery ? "recoveryCode" : "code";
  return (
    <div className={styles.stack}>
      <Field key={name} name={name} invalid={Boolean(shown)} className={styles.field}>
        <FieldLabel>{recovery ? "Código de recuperação" : "Código de 6 números"}</FieldLabel>
        <Input ref={input} className={recovery ? styles.control : styles.code} value={value} required
          onChange={(event) => setValue(event.target.value)} autoFocus={autoFocus} spellCheck={false} autoCapitalize="none"
          inputMode={recovery ? "text" : "numeric"} autoComplete={recovery ? "off" : "one-time-code"}
          // Room for the spaces that come with a pasted code.
          maxLength={recovery ? 20 : 12} />
        <FieldError className={styles.error}>{shown}</FieldError>
      </Field>
      <button type="button" className={styles.link} onClick={() => {
        toggled.current = true;
        setDismissed(attempt);
        setValue("");
        setRecovery(!recovery);
      }}>
        {recovery ? "Usar o código do aplicativo autenticador" : "Usar código de recuperação"}
      </button>
    </div>
  );
}
