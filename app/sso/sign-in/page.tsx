import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { returnPath } from "@/src/identity/return-path";
import { getRuntime } from "@/src/identity/runtime";
import { SsoShell } from "../_components/shell";
import { destinationName, signInNotice } from "../_lib/copy";
import { SignInForm } from "./form";

export const metadata: Metadata = {
  title: "Entre com sua conta | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/** Why this visitor is here again, if their own session says so. */
async function notice() {
  const incoming = await headers();
  const { browser } = await getRuntime();
  const found = await browser.current(incoming);
  return signInNotice(found && {
    expired: browser.expired(found.signedInAt), factor: Boolean(found.factorId), verified: Boolean(found.mfaVerifiedAt),
  });
}

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const incoming = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(incoming)) {
    if (typeof value === "string") params.append(key, value);
    if (Array.isArray(value)) value.forEach((part) => params.append(key, part));
  }
  const query = params.toString();
  // Opened on its own, for example from a bookmark. The account page asks for sign-in if there is no session.
  if (!query) redirect("/account");
  // An application's signed request comes first; otherwise the sign-in may be direct, to a path inside Porto.
  const name = query.length <= 4096 && params.has("sig")
    ? await (await getRuntime()).federation.clientName(params.get("client_id")) : null;
  const returnTo = params.has("sig") || params.has("client_id") ? undefined : returnPath(incoming.return_to);
  const reason = returnTo ? await notice() : undefined;
  return (
    <SsoShell>
      <h1>Entre com sua conta</h1>
      {name ? (
        <>
          <p>Use sua conta do Porto para acessar <strong>{name}</strong>.</p>
          <SignInForm query={query} />
        </>
      ) : returnTo ? (
        <>
          {reason ? <p role="status">{reason}</p> : null}
          <p>Use sua conta do Porto para acessar {destinationName(returnTo)}.</p>
          <SignInForm returnTo={returnTo} />
        </>
      ) : <p>Para entrar, abra o aplicativo que você quer acessar e escolha a opção de login com Porto.</p>}
    </SsoShell>
  );
}
