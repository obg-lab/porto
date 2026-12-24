import type { Metadata } from "next";
import Link from "next/link";
import { membersHref } from "@/src/admin/members";
import { loadGroup } from "@/src/admin/panel";
import { AccessDenied } from "../../../_components/access-denied";
import { requireAdmin, services } from "../../../_server";
import { BackToAccess } from "../../back";
import { DeleteGroup, GroupForm } from "../../forms";

export const metadata: Metadata = { title: "Grupo de membros" };

export default async function GroupPage({ params }: { params: Promise<{ groupId: string }> }) {
  const { groupId } = await params;
  const admin = await requireAdmin(`/admin/access/groups/${encodeURIComponent(groupId)}`);
  if (!admin) return <AccessDenied />;
  const group = await loadGroup(await services(), admin.actorId, groupId);
  if (!group) {
    return (
      <>
        <BackToAccess />
        <div className="empty"><h1>Grupo não encontrado</h1><p>Ele pode ter sido excluído.</p></div>
      </>
    );
  }
  return (
    <>
      <BackToAccess />
      <h1>{group.name}</h1>
      <p><Link className="text-link" href={membersHref({ memberGroupId: group.id })}>Ver pessoas deste grupo</Link></p>
      <GroupForm key={group.id} id={group.id} name={group.name} />
      <DeleteGroup id={group.id} name={group.name} />
    </>
  );
}
