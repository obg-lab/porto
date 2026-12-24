"use client";

import { useState } from "react";
import styles from "./mfa.module.css";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [message, setMessage] = useState("");
  return (
    <>
      <button type="button" className={styles.secondary} onClick={() => navigator.clipboard.writeText(text).then(
        () => setMessage("Copiado."),
        () => setMessage("Não foi possível copiar. Selecione o texto e copie manualmente."),
      )}>{label}</button>
      <span role="status" className={styles.status}>{message}</span>
    </>
  );
}
