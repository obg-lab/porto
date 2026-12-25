import type { Metadata } from "next";
import { AccessDenied } from "../../../_components/access-denied";
import { requireAdmin } from "../../../_server";
import { BackToAccess } from "../../back";
import { NewGroupForm } from "../../forms";

export const metadata: Metadata = { title: "Criar grupo de membros" };

export default async function NewGroupPage() {
  if (!await requireAdmin("/admin/access/groups/new")) return <AccessDenied />;
  return (
    <>
      <BackToAccess />
      <h1>Criar grupo de membros</h1>
      <p className="lead">Um grupo de membros reúne as pessoas que abrem os mesmos recursos. Ele não dá papel administrativo.</p>
      <NewGroupForm />
    </>
  );
}
