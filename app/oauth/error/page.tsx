// Where a sign-in ends when the authorization request can no longer be honoured, for example because the
// application was disabled after the sign-in page opened. The address carries error codes; none is shown.
import type { Metadata } from "next";
import { SsoShell } from "../../sso/_components/shell";

export const metadata: Metadata = {
  title: "Não foi possível entrar | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function AuthorizationErrorPage() {
  return (
    <SsoShell>
      <h1>Não foi possível entrar no aplicativo</h1>
      <p>O pedido de login não vale mais, ou o aplicativo não está disponível. Volte ao aplicativo e tente novamente.</p>
      <p>Se continuar, fale com quem administra a sua comunidade.</p>
    </SsoShell>
  );
}
