"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { PasswordState } from "../../sso/_lib/account-steps";
import { ErrorSummary, problemsOf } from "../../sso/_components/error-summary";
import { PasswordField } from "../../sso/_components/fields";
import { DeniedNotice } from "../../sso/mfa/_components/denied-notice";
import ui from "../../sso/mfa/_components/mfa.module.css";
import { changePassword } from "../actions";

function Form({ email, onDone, onClose }: { email: string; onDone: () => void; onClose: () => void }) {
  const [state, submit, pending] = useActionState<PasswordState, FormData>(changePassword, { status: "idle" });
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => { form.current?.querySelector<HTMLInputElement>("#campo-currentPassword")?.focus(); }, []);
  useEffect(() => { if (state.status === "done") onDone(); }, [state, onDone]);
  if (state.status === "signed_out") return <DeniedNotice href="/sso/sign-in?return_to=%2Faccount" />;
  const errors = state.status === "errors" ? state.errors : {};
  return (
    <form ref={form} action={submit} className={ui.form} noValidate>
      <ErrorSummary problems={problemsOf(state)} attempt={state} />
      {/* Tells password managers which account the new password belongs to. */}
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <PasswordField name="currentPassword" label="Senha atual" autoComplete="current-password" error={errors.currentPassword} />
      <PasswordField name="newPassword" label="Nova senha" autoComplete="new-password" hint="Use de 12 a 128 caracteres."
        error={errors.newPassword} />
      <div className={ui.row}>
        <button className={ui.primary} type="submit" disabled={pending}>{pending ? "Salvando…" : "Salvar nova senha"}</button>
        <button className={ui.secondary} type="button" onClick={onClose}>Cancelar</button>
      </div>
    </form>
  );
}

export function Password({ email }: { email: string }) {
  const [view, setView] = useState<"closed" | "open" | "done" | "canceled">("closed");
  const opener = useRef<HTMLButtonElement>(null);
  const done = useRef<HTMLParagraphElement>(null);
  const [finish] = useState(() => () => setView("done"));
  useEffect(() => {
    if (view === "done") done.current?.focus();
    if (view === "canceled") opener.current?.focus();
  }, [view]);
  return (
    <section className={ui.card} aria-labelledby="senha-titulo">
      <h2 id="senha-titulo">Senha</h2>
      <p>Ao trocar a senha, as outras sessões desta conta são encerradas. Este navegador continua conectado.</p>
      <p ref={done} role="status" tabIndex={-1} className={view === "done" ? ui.success : ui.status}>
        {view === "done" ? "Senha alterada. As outras sessões foram encerradas." : ""}
      </p>
      {view === "open" ? <Form email={email} onDone={finish} onClose={() => setView("canceled")} />
        : <button ref={opener} type="button" className={ui.secondary} onClick={() => setView("open")}>Alterar senha</button>}
    </section>
  );
}
