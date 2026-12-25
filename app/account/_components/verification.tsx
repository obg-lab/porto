"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef } from "react";
import type { VerificationState } from "../../sso/_lib/account-steps";
import ui from "../../sso/mfa/_components/mfa.module.css";
import { DeniedNotice } from "../../sso/mfa/_components/denied-notice";
import styles from "../account.module.css";
import { sendVerification } from "../actions";

export function Verification({ email, verified, emailAvailable }: { email: string; verified: boolean; emailAvailable: boolean }) {
  const [state, submit, pending] = useActionState<VerificationState, FormData>(sendVerification, { status: "idle" });
  const router = useRouter();
  const answer = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.status === "idle") return;
    // Confirmed in another tab: read the account again.
    if (state.status === "already_verified") router.refresh();
    answer.current?.focus();
  }, [state, router]);
  const message = state.status === "sent" ? `Enviamos um link para ${email}. Ele vale por 24 horas.`
    : state.status === "message" || state.status === "error" ? state.message : "";
  return (
    <section className={ui.card} aria-labelledby="verificacao-titulo">
      <h2 id="verificacao-titulo">Confirmação do e-mail</h2>
      {verified ? <p className={styles.good}><span aria-hidden="true">✓ </span>E-mail confirmado</p> : (
        <>
          <p className={styles.pending}><span aria-hidden="true">– </span>E-mail não confirmado</p>
          <p>Sem a confirmação, não dá para recuperar a senha por e-mail.</p>
          <p ref={answer} role="status" tabIndex={-1} className={state.status === "sent" ? ui.success : ui.status}>{message}</p>
          {state.status === "signed_out" ? <DeniedNotice href="/sso/sign-in?return_to=%2Faccount" />
            : emailAvailable ? (
              <form action={submit}>
                <button type="submit" className={ui.secondary} disabled={pending}>
                  {pending ? "Enviando…" : "Enviar link de confirmação"}
                </button>
              </form>
            ) : <p className={ui.notice}>O envio de e-mail não está disponível. Peça ajuda à administração da comunidade.</p>}
        </>
      )}
    </section>
  );
}
