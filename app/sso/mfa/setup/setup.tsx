"use client";

import { Enrollment } from "../_components/enrollment";
import { confirmSetup } from "./actions";

export function Setup({ qr, secret, returnTo }: { qr: string; secret: string; returnTo: string }) {
  return <Enrollment qr={qr} secret={secret} confirm={confirmSetup} continueLabel="Continuar"
    signInHref={`/sso/sign-in?return_to=${encodeURIComponent(returnTo)}`}
    // `replace`: going back must not return to the codes.
    onContinue={() => window.location.replace(returnTo)} />;
}
