"use client";

// What an action returned when it did not succeed, and the way to recover.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import type { ActionResult } from "@/src/admin/panel";
import { signInPath } from "@/src/admin/session";

export function useAction<T>(action: (input: unknown) => Promise<ActionResult<T>>) {
  const [result, setResult] = useState<ActionResult<T>>();
  const [pending, start] = useTransition();
  const run = useCallback((input: unknown) => start(async () => {
    setResult(undefined);
    try {
      const next = await action(input);
      start(() => setResult(next));
    } catch (error) {
      // An action that redirects rejects like this once the router is already on its way.
      if ((error as { digest?: string }).digest?.startsWith("NEXT_REDIRECT")) return;
      start(() => setResult({
        status: "failed",
        message: "Não foi possível falar com o Porto. Não sabemos se a mudança foi salva: recarregue a página para conferir.",
      }));
    }
  }), [action]);
  return { result, pending, run, reset: useCallback(() => setResult(undefined), []) };
}

export function Outcome<T>({ result }: { result: ActionResult<T> | undefined }) {
  const router = useRouter();
  // Permission lost: render the page again, which replaces the content with the access message.
  const forbidden = result?.status === "denied" && result.reason === "forbidden";
  useEffect(() => { if (forbidden) router.refresh(); }, [forbidden, router]);

  if (!result || result.status === "ok" || result.status === "invalid" || forbidden) return null;
  if (result.status === "denied") {
    const href = signInPath(result.reason, window.location.pathname + window.location.search);
    return (
      <div className="notice warning" role="alert">
        <p>{result.reason === "mfa_setup" ? "Configure o segundo fator para continuar." : "Sua sessão expirou."}{" "}
          Entre novamente para voltar a esta página. O que não foi salvo se perde.</p>
        <a className="button secondary" href={href!}>Entrar novamente</a>
      </div>
    );
  }
  if (result.status === "blocked") {
    return (
      <div className="notice warning" role="alert">
        <p>{result.message} Remova primeiro:</p>
        <ul className="blockers">
          {result.blockers.map((blocker) => (
            <li key={blocker.label}>{blocker.href ? <Link href={blocker.href}>{blocker.label}</Link> : blocker.label}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (result.status === "conflict") {
    return (
      <div className="notice warning" role="alert">
        <p>{result.message}</p>
        <button type="button" className="button secondary" onClick={() => window.location.reload()}>Recarregar</button>
      </div>
    );
  }
  return (
    <div className="notice error" role="alert">
      <p>{result.message}</p>
      {result.requestId ? <p>Código da solicitação: <code>{result.requestId}</code></p> : null}
    </div>
  );
}

/** Moves focus to the first field the server rejected. */
export function useFocusInvalid(form: React.RefObject<HTMLFormElement | null>, result: ActionResult<unknown> | undefined) {
  useEffect(() => {
    if (result?.status === "invalid") form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [form, result]);
}
