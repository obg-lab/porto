import type { Metadata } from "next";
import { Suspense } from "react";
import { roleNames } from "@/src/admin/members";
import { emailConfig } from "@/src/email/config";
import { AccessDenied } from "../../_components/access-denied";
import { EmailNotConfigured } from "../../_components/email-not-configured";
import { requireAdmin } from "../../_server";
import { InviteForm, NewPersonForm } from "./form";

export const metadata: Metadata = { title: "Adicionar pessoa" };

export default async function NewPersonPage() {
  const admin = await requireAdmin("/admin/members/new");
  if (!admin) return <AccessDenied />;
  const roles = [
    { value: "member", label: roleNames.member },
    { value: "community_admin", label: roleNames.community_admin },
    ...(admin.group === "owner" ? [{ value: "owner", label: roleNames.owner }] : []),
  ];
  const email = emailConfig();
  return (
    <>
      <h1>Adicionar pessoa</h1>
      <p className="lead">
        {email.provider
          ? "A pessoa recebe um link por e-mail, válido por 7 dias, e cria a própria senha. A conta nasce sem acesso a nenhum recurso."
          : "A conta nasce sem acesso a nenhum recurso. Você dá acesso depois."}
      </p>
      {email.provider ? null : (
        <EmailNotConfigured variable={email.variable}>
          Sem e-mail não há convite. Até lá, crie a conta com uma senha temporária.
        </EmailNotConfigured>
      )}
      {/* A boundary of its own: React 19.2 can hydrate a form that arrives late with other field IDs (see the shell). */}
      <Suspense>{email.provider ? <InviteForm roles={roles} /> : <NewPersonForm roles={roles} />}</Suspense>
    </>
  );
}
