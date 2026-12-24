import type { Metadata } from "next";
import { roleNames } from "@/src/admin/members";
import { AccessDenied } from "../../_components/access-denied";
import { requireAdmin } from "../../_server";
import { NewPersonForm } from "./form";

export const metadata: Metadata = { title: "Adicionar pessoa" };

export default async function NewPersonPage() {
  const admin = await requireAdmin("/admin/members/new");
  if (!admin) return <AccessDenied />;
  const roles = [
    { value: "member", label: roleNames.member },
    { value: "community_admin", label: roleNames.community_admin },
    ...(admin.group === "owner" ? [{ value: "owner", label: roleNames.owner }] : []),
  ];
  return (
    <>
      <h1>Adicionar pessoa</h1>
      <p className="lead">A conta nasce sem acesso a nenhum recurso. Você dá acesso depois.</p>
      <NewPersonForm roles={roles} />
    </>
  );
}
