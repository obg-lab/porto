import type { Metadata } from "next";
import { AccessDenied } from "../../../_components/access-denied";
import { requireAdmin, services } from "../../../_server";
import { BackToAccess } from "../../back";
import { NewResourceForm } from "../../forms";

export const metadata: Metadata = { title: "Criar recurso" };

export default async function NewResourcePage() {
  const admin = await requireAdmin("/admin/access/resources/new");
  if (!admin) return <AccessDenied />;
  const { access } = await services();
  const resources = await access.listResources(admin.actorId);
  return (
    <>
      <BackToAccess />
      <h1>Criar recurso</h1>
      <p className="lead">Um recurso é algo que os membros abrem, como um fórum ou um curso.</p>
      <NewResourceForm mcpResource={access.mcpResource}
        apiTaken={resources.some((resource) => resource.audience === access.mcpResource)} />
    </>
  );
}
