"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";

export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  // The failure came from the server render, so ask for it again before clearing the boundary.
  const retry = () => startTransition(() => {
    router.refresh();
    reset();
  });
  return (
    <div className="notice error" role="alert">
      <h1>Não foi possível carregar esta página</h1>
      <p>Nada foi alterado. Tente novamente em instantes.</p>
      {error.digest ? <p>Código da solicitação: <code>{error.digest}</code></p> : null}
      <button type="button" className="button secondary" onClick={retry}>Tentar novamente</button>
    </div>
  );
}
