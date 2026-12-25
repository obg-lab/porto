import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { getRuntime } from "@/src/identity/runtime";
import { SsoShell } from "../_components/shell";
import ui from "../mfa/_components/mfa.module.css";
import { destinationName } from "../_lib/copy";
import { SecondFactorForm } from "./form";

export const metadata: Metadata = {
  title: "Confirme sua identidade | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function SecondFactorPage() {
  const incoming = await headers();
  const { mfa, federation } = await getRuntime();
  const pending = await mfa.pendingSignIn(incoming);
  if (pending.status === "none") {
    return (
      <SsoShell>
        <h1>Nenhum login em andamento</h1>
        <p>Para entrar, abra o aplicativo que você quer acessar e escolha a opção de login com Porto.</p>
        <Link className={ui.textLink} href="/sso/sign-in?return_to=%2Fadmin">Entrar na administração</Link>
      </SsoShell>
    );
  }
  const application = pending.returnTo ? null : await federation.clientName(pending.clientId);
  return (
    <SsoShell>
      <h1>Confirme sua identidade</h1>
      <SecondFactorForm intro={<p>Para acessar {pending.returnTo
        ? destinationName(pending.returnTo) : <strong>{application ?? "o aplicativo"}</strong>}, digite o código do seu aplicativo autenticador.</p>}
        restart={pending.returnTo
        ? { href: `/sso/sign-in?return_to=${encodeURIComponent(pending.returnTo)}` }
        : { application: application ?? "o aplicativo" }} />
    </SsoShell>
  );
}
