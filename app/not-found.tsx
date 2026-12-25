import type { Metadata } from "next";
import { SsoShell } from "./sso/_components/shell";
import ui from "./sso/mfa/_components/mfa.module.css";

export const metadata: Metadata = { title: "Página não encontrada | Porto" };

export default function NotFound() {
  return (
    <SsoShell>
      <h1>Página não encontrada</h1>
      <p>O endereço pode estar incompleto ou ter mudado. Confira o link que você abriu.</p>
      <a className={ui.textLink} href="/account">Ir para Minha conta</a>
    </SsoShell>
  );
}
