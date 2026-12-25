import type { Metadata } from "next";
import { emailConfig } from "@/src/email/config";
import { returnPath } from "@/src/identity/return-path";
import { SsoShell } from "../_components/shell";
import styles from "../mfa/_components/mfa.module.css";
import { RecoveryForm } from "./form";

export const metadata: Metadata = {
  title: "Recuperar senha | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function RecoveryPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const incoming = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(incoming)) {
    for (const part of [value ?? []].flat()) params.append(key, part);
  }
  // An application's signed request is carried through; otherwise the way back is a path inside Porto.
  const query = params.has("sig") ? params.toString() : undefined;
  const returnTo = query ? undefined : returnPath(incoming.return_to);
  const back = query ? `/sso/sign-in?${query}` : returnTo ? `/sso/sign-in?return_to=${encodeURIComponent(returnTo)}` : undefined;
  return (
    <SsoShell>
      <h1>Recuperar senha</h1>
      {emailConfig().provider ? <RecoveryForm query={query} returnTo={returnTo} back={back} /> : (
        <div className={styles.outcome}>
          <div className={styles.notice}>
            <p>A recuperação por e-mail não está disponível agora. Peça ajuda à administração da comunidade.</p>
          </div>
          {back ? <a className={styles.textLink} href={back}>Voltar para entrar</a> : null}
        </div>
      )}
    </SsoShell>
  );
}
