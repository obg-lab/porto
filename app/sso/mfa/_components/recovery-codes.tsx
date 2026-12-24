"use client";

// Shown once: the codes live only in this component's state and go away with it.
import { useEffect, useRef, useState } from "react";
import { CopyButton } from "./copy-button";
import styles from "./mfa.module.css";

function download(codes: string[]) {
  const url = URL.createObjectURL(new Blob([`Códigos de recuperação do Porto\n\n${codes.join("\n")}\n`], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "porto-codigos-de-recuperacao.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function RecoveryCodes({ codes, continueLabel, onContinue }: {
  codes: string[]; continueLabel: string; onContinue: () => void;
}) {
  const [saved, setSaved] = useState(false);
  const [missing, setMissing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);

  return (
    <div className={styles.stack}>
      <h2 ref={heading} tabIndex={-1}>Guarde seus códigos de recuperação</h2>
      <p>Cada código funciona uma vez, no lugar do aplicativo autenticador. Eles <strong>não serão mostrados novamente</strong>.</p>
      <ul className={styles.codes} aria-label="Códigos de recuperação">
        {codes.map((code) => <li key={code}>{code}</li>)}
      </ul>
      <div className={styles.row}>
        <CopyButton text={codes.join("\n")} label="Copiar códigos" />
        <button type="button" className={styles.secondary} onClick={() => download(codes)}>Baixar arquivo</button>
      </div>
      <label className={styles.check}>
        <input ref={confirmation} type="checkbox" checked={saved} aria-invalid={missing || undefined}
          aria-describedby={missing ? "saved-error" : undefined}
          onChange={(event) => { setSaved(event.target.checked); setMissing(false); }} />
        Guardei os códigos em um lugar seguro
      </label>
      {missing ? <p id="saved-error" role="alert" className={styles.error}>Confirme que guardou os códigos para continuar.</p> : null}
      <button type="button" className={styles.primary} onClick={() => {
        if (saved) return onContinue();
        setMissing(true);
        confirmation.current?.focus();
      }}>{continueLabel}</button>
    </div>
  );
}
