"use client";

import { useEffect, useRef, useState } from "react";
import ui from "../../sso/mfa/_components/mfa.module.css";
import { SecondFactorSettings } from "../../sso/mfa/_components/settings";
import styles from "../account.module.css";
import { confirmReplacement, createRecoveryCodes, removeFactor, replaceFactor } from "../actions";

const actions = { replace: replaceFactor, createCodes: createRecoveryCodes, confirm: confirmReplacement };

export function SecondFactor({ enabled, recoveryCodesLeft, removable }: {
  enabled: boolean; recoveryCodesLeft: number; removable: boolean;
}) {
  // Kept here: after a removal the settings give way to the offer to set it up again.
  const [removed, setRemoved] = useState(false);
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (removed && !enabled) notice.current?.focus(); }, [removed, enabled]);
  return (
    <section className={styles.factor} aria-labelledby="fator-titulo">
      <div className={ui.card}>
        <h2 id="fator-titulo">Segundo fator</h2>
        {enabled ? (
          <p className={styles.good}><span aria-hidden="true">✓ </span>Ativo. Ao entrar, pedimos a senha e um código do seu celular.</p>
        ) : (
          <>
            {removed ? <p ref={notice} role="status" tabIndex={-1} className={ui.success}>Segundo fator removido.</p> : null}
            <p className={styles.pending}><span aria-hidden="true">– </span>Não configurado</p>
            <p>Além da senha, peça um código do seu celular para entrar.</p>
            <a className={ui.secondary} href="/sso/mfa/setup?return_to=%2Faccount">Configurar segundo fator</a>
          </>
        )}
      </div>
      {enabled ? (
        <SecondFactorSettings actions={removable ? { ...actions, remove: removeFactor } : actions}
          recoveryCodesLeft={recoveryCodesLeft} signInHref="/sso/sign-in?return_to=%2Faccount"
          onRemoved={() => setRemoved(true)} />
      ) : null}
    </section>
  );
}
