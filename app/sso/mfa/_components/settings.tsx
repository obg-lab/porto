"use client";

// Changing an active second factor. The actions come from the page, so the panel and "Minha conta" can each
// apply their own checks. Removal is offered only where its action is given: to members.
import { Field, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { PasswordInput, PasswordInputControl } from "@ui-sdk/react/password-input";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import type { ChangeState, Intent } from "../../_lib/steps";
import { CodeField } from "./code-field";
import { DeniedNotice } from "./denied-notice";
import { type ConfirmAction, Enrollment } from "./enrollment";
import styles from "./mfa.module.css";
import { RecoveryCodes } from "./recovery-codes";

type ChangeAction = (state: ChangeState, form: FormData) => Promise<ChangeState>;
export type SettingsActions = {
  replace: ChangeAction; createCodes: ChangeAction; confirm: ConfirmAction; remove?: ChangeAction;
};

const changes: Record<Intent, { title: string; description: string; open: string; submit: string; done: string }> = {
  replace: {
    title: "Trocar o aplicativo autenticador",
    description: "Use ao trocar de celular ou de aplicativo. O atual continua valendo até você confirmar o novo.",
    open: "Trocar aplicativo", submit: "Continuar", done: "Aplicativo autenticador trocado.",
  },
  codes: {
    title: "Gerar novos códigos de recuperação",
    description: "Use se perdeu os códigos ou se outra pessoa pode tê-los visto. Os antigos deixam de valer.",
    open: "Gerar novos códigos", submit: "Gerar códigos", done: "Novos códigos de recuperação ativos.",
  },
  remove: {
    title: "Remover o segundo fator",
    description: "Sua conta volta a pedir só a senha, e os códigos de recuperação deixam de valer.",
    open: "Remover segundo fator", submit: "Confirmar remoção", done: "Segundo fator removido.",
  },
};

function Change({ intent, actions, signInHref, onClose, onDone }: {
  intent: Intent; actions: SettingsActions; signInHref: string; onClose: () => void; onDone: () => void;
}) {
  const [state, submit, pending] = useActionState<ChangeState, FormData>(
    { replace: actions.replace, codes: actions.createCodes, remove: actions.remove! }[intent], { status: "idle" });
  const [password, setPassword] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state.status === "error" && state.field === "password") input.current?.focus();
  }, [state]);
  useEffect(() => { if (state.status === "removed") onDone(); }, [state, onDone]);

  if (state.status === "codes") return <RecoveryCodes codes={state.recoveryCodes} continueLabel="Concluir" onContinue={onDone} />;
  if (state.status === "scan") {
    return <Enrollment qr={state.qr} secret={state.secret} confirm={actions.confirm} signInHref={signInHref}
      continueLabel="Concluir" onContinue={onDone} />;
  }
  if (state.status === "denied") return <DeniedNotice href={signInHref} />;
  const error = (field: "password" | "proof") => state.status === "error" && state.field === field ? state.message : undefined;
  return (
    <form action={submit} className={styles.form} noValidate>
      <Field name="password" invalid={Boolean(error("password"))} className={styles.field}>
        <FieldLabel>Senha</FieldLabel>
        <PasswordInput className={styles.password} autoComplete="current-password" required
          value={password} onValueChange={setPassword}>
          <PasswordInputControl ref={input} className={styles.control} maxLength={128} autoFocus />
        </PasswordInput>
        <FieldError className={styles.error}>{error("password")}</FieldError>
      </Field>
      <CodeField attempt={state} error={error("proof")} />
      {state.status === "error" && !state.field ? <p role="alert" className={styles.error}>{state.message}</p> : null}
      <div className={styles.row}>
        <button className={intent === "remove" ? `${styles.primary} ${styles.danger}` : styles.primary} type="submit" disabled={pending}>{pending ? "Verificando…" : changes[intent].submit}</button>
        <button className={styles.secondary} type="button" onClick={onClose}>Cancelar</button>
      </div>
    </form>
  );
}

export function SecondFactorSettings({ actions, recoveryCodesLeft, signInHref, onRemoved }: {
  actions: SettingsActions; recoveryCodesLeft: number; signInHref: string; onRemoved?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Intent>();
  const [done, setDone] = useState("");
  const [closed, setClosed] = useState<Intent>();
  const openers = useRef<Partial<Record<Intent, HTMLButtonElement | null>>>({});
  // Closing a form returns focus to the button that opened it.
  useEffect(() => { if (closed) openers.current[closed]?.focus(); }, [closed]);

  function close(intent: Intent, message = "") {
    setOpen(undefined);
    setClosed(intent);
    setDone(message);
    if (intent === "remove" && message) onRemoved?.();
    if (message) router.refresh();
  }

  return (
    <div className={styles.stack}>
      <p role="status" className={done ? styles.success : styles.status}>{done}</p>
      <p>
        {recoveryCodesLeft === 1 ? "Resta 1 código de recuperação." : `Restam ${recoveryCodesLeft} códigos de recuperação.`}
      </p>
      {(Object.keys(changes) as Intent[]).filter((intent) => intent !== "remove" || actions.remove).map((intent) => (
        <section key={intent} className={styles.card} aria-labelledby={`${intent}-title`}>
          <h2 id={`${intent}-title`}>{changes[intent].title}</h2>
          <p>{changes[intent].description}</p>
          {open === intent ? (
            <Change intent={intent} actions={actions} signInHref={signInHref}
              onClose={() => close(intent)} onDone={() => close(intent, changes[intent].done)} />
          ) : (
            <button ref={(element) => { openers.current[intent] = element; }} type="button" className={styles.secondary}
              onClick={() => { setOpen(intent); setClosed(undefined); setDone(""); }}>{changes[intent].open}</button>
          )}
        </section>
      ))}
    </div>
  );
}
