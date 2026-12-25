import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/src/identity/runtime";
import { AccessDenied } from "../_components/access-denied";
import { requireAdmin } from "../_server";
import { Settings } from "./settings";

export const metadata: Metadata = { title: "Segurança da conta" };

export default async function SecurityPage() {
  if (!await requireAdmin("/admin/security")) return <AccessDenied />;
  const incoming = await headers();
  const status = await (await getRuntime()).mfa.status(incoming);
  // The session ended between the two reads.
  if (status.status !== "ok") redirect("/sso/sign-in?return_to=%2Fadmin%2Fsecurity");
  return (
    <>
      <h1>Segurança da conta</h1>
      <p className="lead">O segundo fator está ativo. Para mudar, confirme sua senha e um código atual.</p>
      <Settings recoveryCodesLeft={status.recoveryCodesLeft} />
    </>
  );
}
