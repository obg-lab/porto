import type { Metadata } from "next";
import { getRuntime } from "@/src/identity/runtime";
import { SsoShell } from "../sso/_components/shell";
import { VerifyEmail } from "./form";

export const metadata: Metadata = {
  title: "Confirme seu e-mail | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

// Opening the link only reads: mail scanners open links.
export default async function VerifyEmailPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await searchParams;
  const { accounts } = await getRuntime();
  const found = typeof token === "string" ? await accounts.openVerification(token) : { status: "invalid" as const };
  return (
    <SsoShell>
      <h1>Confirme seu e-mail</h1>
      <VerifyEmail link={found.status === "ok" ? { token: token as string, email: found.email } : undefined} />
    </SsoShell>
  );
}
