"use client";

// A client secret, shown once (Spec 008). It exists only in the memory of this page: it is never in a URL,
// in HTML the server renders, or in storage.
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

function CopyValue({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const code = useRef<HTMLElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      getSelection()?.selectAllChildren(code.current!);
      setState("failed");
    }
  }
  return (
    <div className="copy-value">
      <span className="copy-label">{label}</span>
      <code ref={code}>{value}</code>
      <button type="button" className="button secondary small" onClick={copy} aria-label={`Copiar ${label.toLowerCase()}`}>
        Copiar
      </button>
      <span className="hint" role="status">
        {state === "copied" ? "Copiado." : state === "failed" ? "Não foi possível copiar. O texto está selecionado: copie manualmente." : ""}
      </span>
    </div>
  );
}

export function ClientId({ value }: { value: string }) {
  return <CopyValue label="ID do cliente" value={value} />;
}

export function SecretPanel({ clientId, secret, onDone }: { clientId: string; secret: string; onDone: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  // The browser may keep this document for "back" after leaving the site: clear it before that happens.
  useEffect(() => {
    const clear = () => flushSync(onDone);
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, [onDone]);
  return (
    <section className="review secret" aria-labelledby="secret-title">
      <h2 id="secret-title" ref={heading} tabIndex={-1}>Guarde o segredo agora</h2>
      <p className="notice warning">
        Este segredo não pode ser mostrado de novo. Se ele se perder, troque por outro.
      </p>
      <CopyValue label="ID do cliente" value={clientId} />
      <CopyValue label="Segredo" value={secret} />
      <button type="button" className="button secondary" onClick={onDone}>Já guardei, ocultar o segredo</button>
    </section>
  );
}
