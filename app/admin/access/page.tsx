import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { loadMatrix } from "@/src/admin/panel";
import { AccessDenied } from "../_components/access-denied";
import { PlusIcon } from "../_components/icons";
import { OnceNotice } from "../_components/once-notice";
import { requireAdmin, services } from "../_server";
import { AccessMatrix } from "./matrix";

export const metadata: Metadata = { title: "Grupos e recursos" };

const saved = new Map([
  ["resource-created", "Recurso criado."],
  ["resource-removed", "Recurso excluído."],
  ["group-created", "Grupo de membros criado."],
  ["group-removed", "Grupo de membros excluído."],
]);

async function Access({ actorId }: { actorId: string }) {
  const { resources, groups } = await loadMatrix(await services(), actorId);
  return (
    <>
      {resources.length ? (
        <>
          {groups.length ? null : (
            <p>Crie um grupo de membros para incluir recursos nele. Quem participa do grupo abre tudo o que ele inclui.</p>
          )}
          <AccessMatrix resources={resources} groups={groups} />
        </>
      ) : (
        <div className="empty">
          <p>Um recurso é algo que os membros abrem, como um fórum ou um curso. Crie um para dar acesso a ele.</p>
          {groups.length ? null : <p>Um grupo de membros reúne as pessoas que abrem os mesmos recursos.</p>}
        </div>
      )}
      {groups.length ? (
        <section className="card" aria-labelledby="groups-title">
          <h2 id="groups-title">Grupos de membros</h2>
          <ul className="chips links">
            {groups.map((group) => <li key={group.id}><Link href={`/admin/access/groups/${group.id}`}>{group.name}</Link></li>)}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export default async function AccessPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const notice = saved.get(String((await searchParams).saved));
  const admin = await requireAdmin("/admin/access");
  if (!admin) return <AccessDenied />;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Grupos e recursos</h1>
          <p className="lead">Defina o que cada grupo de membros libera.</p>
        </div>
        <div className="head-actions">
          <Link className="button primary" href="/admin/access/resources/new"><PlusIcon /> Criar recurso</Link>
          <Link className="button secondary" href="/admin/access/groups/new"><PlusIcon /> Criar grupo de membros</Link>
        </div>
      </div>
      {notice ? <OnceNotice param="saved">{notice}</OnceNotice> : null}
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando grupos e recursos…</span></div>}>
        <Access actorId={admin.actorId} />
      </Suspense>
    </>
  );
}
