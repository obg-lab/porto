import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { returnPath } from "@/src/identity/return-path";
import { getRuntime } from "@/src/identity/runtime";
import { SsoShell } from "../../_components/shell";
import { qrSvg } from "../../_lib/qr";
import { Setup } from "./setup";

export const metadata: Metadata = {
  title: "Configure o segundo fator | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function SetupPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const returnTo = returnPath((await searchParams).return_to) ?? "/admin";
  const signIn = `/sso/sign-in?return_to=${encodeURIComponent(returnTo)}`;
  const incoming = await headers();
  const { mfa } = await getRuntime();
  const status = await mfa.status(incoming);
  if (status.status !== "ok") redirect(signIn);
  // Members set it up in "Minha conta" (Spec 005), where they can also remove it.
  if (status.enabled || status.group === "member") redirect(returnTo);
  const setup = await mfa.beginSetup(incoming);
  if (setup.status === "already_enabled") redirect(returnTo);
  if (setup.status !== "ok") redirect(signIn);
  return (
    <SsoShell>
      <h1>Configure o segundo fator</h1>
      <p>Para administrar a comunidade, além da senha você vai precisar de um código do seu celular.</p>
      <Setup qr={qrSvg(setup.uri)} secret={setup.secret} returnTo={returnTo} />
    </SsoShell>
  );
}
