"use client";

// Adding a secret to the authenticator app, confirming it, and keeping the recovery codes that follow.
import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { useActionState, useEffect, useRef, useState } from "react";
import { groupSecret } from "../../_lib/copy";
import type { SetupState } from "../../_lib/steps";
import { CopyButton } from "./copy-button";
import { DeniedNotice } from "./denied-notice";
import styles from "./mfa.module.css";
import { RecoveryCodes } from "./recovery-codes";

export type ConfirmAction = (state: SetupState, form: FormData) => Promise<SetupState>;

/** `qr` is SVG drawn by the server from the same secret. */
export function Enrollment({ qr, secret, confirm, signInHref, continueLabel, onContinue }: {
  qr: string; secret: string; confirm: ConfirmAction; signInHref: string; continueLabel: string; onContinue: () => void;
}) {
  const [state, submit, pending] = useActionState<SetupState, FormData>(confirm, { status: "idle" });
  const [code, setCode] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state.status !== "error") return;
    input.current?.focus();
    input.current?.select();
  }, [state]);

  if (state.status === "codes") {
    return <RecoveryCodes codes={state.recoveryCodes} continueLabel={continueLabel} onContinue={onContinue} />;
  }
  if (state.status === "denied") return <DeniedNotice href={signInHref} />;
  return (
    <div className={styles.stack}>
      <h2>Escaneie o QR code</h2>
      <p>Abra um aplicativo autenticador no celular, adicione uma conta e aponte a câmera para a imagem.</p>
      <div className={styles.qr} role="img" aria-label="QR code para o aplicativo autenticador" dangerouslySetInnerHTML={{ __html: qr }} />
      <p>Não consegue escanear? Digite esta chave no aplicativo:</p>
      <p className={styles.secret} translate="no">{groupSecret(secret)}</p>
      <div className={styles.row}><CopyButton text={secret} label="Copiar chave" /></div>
      <h2>Confirme o código</h2>
      <form action={submit} className={styles.form} noValidate>
        <Field name="code" invalid={state.status === "error"} className={styles.field}>
          <FieldLabel>Código de 6 números</FieldLabel>
          <Input ref={input} className={styles.code} value={code} onChange={(event) => setCode(event.target.value)}
            inputMode="numeric" autoComplete="one-time-code" spellCheck={false} maxLength={12} required />
          <FieldError className={styles.error}>{state.status === "error" ? state.message : undefined}</FieldError>
        </Field>
        {state.status === "stale" ? (
          <div className={styles.stack} role="alert">
            <p className={styles.error}>Esta chave não vale mais. Carregue uma nova e adicione de novo no aplicativo.</p>
            <button type="button" className={styles.secondary} onClick={() => window.location.reload()}>Carregar nova chave</button>
          </div>
        ) : null}
        <button className={styles.primary} type="submit" disabled={pending}>{pending ? "Confirmando…" : "Ativar segundo fator"}</button>
      </form>
    </div>
  );
}
