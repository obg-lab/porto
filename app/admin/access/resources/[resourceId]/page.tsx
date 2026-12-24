import type { Metadata } from "next";
import { loadResource } from "@/src/admin/panel";
import { AccessDenied } from "../../../_components/access-denied";
import { requireAdmin, services } from "../../../_server";
import { BackToAccess } from "../../back";
import { DeleteResource, ResourceForm } from "../../forms";

export const metadata: Metadata = { title: "Recurso" };

export default async function ResourcePage({ params }: { params: Promise<{ resourceId: string }> }) {
  const { resourceId } = await params;
  const admin = await requireAdmin(`/admin/access/resources/${encodeURIComponent(resourceId)}`);
  if (!admin) return <AccessDenied />;
  const resource = await loadResource(await services(), admin.actorId, resourceId);
  if (!resource) {
    return (
      <>
        <BackToAccess />
        <div className="empty"><h1>Recurso não encontrado</h1><p>Ele pode ter sido excluído.</p></div>
      </>
    );
  }
  return (
    <>
      <BackToAccess />
      <h1>{resource.name}</h1>
      <dl className="card facts">
        <div><dt>Identificador</dt><dd>{resource.key}</dd></div>
        <div><dt>Tipo</dt><dd>{resource.type === "api" ? "API" : "Aplicativo"}</dd></div>
        {resource.audience ? <div><dt>Servidor MCP</dt><dd>{resource.audience}</dd></div> : null}
      </dl>
      <ResourceForm key={resource.id} id={resource.id} name={resource.name} url={resource.url} />
      <DeleteResource id={resource.id} name={resource.name} />
    </>
  );
}
