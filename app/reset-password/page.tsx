import type { Metadata } from "next";
import { getRuntime } from "@/src/identity/runtime";
import { SsoShell } from "../sso/_components/shell";
import { ResetPassword } from "./form";

export const metadata: Metadata = {
  title: "Crie uma nova senha | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

// Opening the link only reads: mail scanners open links.
export default async function ResetPasswordPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await searchParams;
  const { accounts } = await getRuntime();
  const found = typeof token === "string" ? await accounts.openPasswordReset(token) : { status: "invalid" as const };
  return (
    <SsoShell>
      <h1>Crie uma nova senha</h1>
      <ResetPassword link={found.status === "ok" ? { token: token as string, email: found.email } : undefined} />
    </SsoShell>
  );
}
