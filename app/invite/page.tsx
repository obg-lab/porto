import type { Metadata } from "next";
import { getRuntime } from "@/src/identity/runtime";
import { SsoShell } from "../sso/_components/shell";
import { AcceptInvitation } from "./form";

export const metadata: Metadata = {
  title: "Aceite seu convite | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

// Opening the link only reads: mail scanners open links.
export default async function InvitePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await searchParams;
  const { invitations } = await getRuntime();
  const found = typeof token === "string" ? await invitations.open(token) : { status: "invalid" as const };
  return (
    <SsoShell>
      <h1>Aceite seu convite</h1>
      <AcceptInvitation invitation={found.status === "ok"
        ? { token: token as string, email: found.email, community: found.community } : undefined} />
    </SsoShell>
  );
}
