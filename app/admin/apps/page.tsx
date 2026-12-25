import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { loadApps } from "@/src/admin/apps";
import { AccessDenied } from "../_components/access-denied";
import { PlusIcon } from "../_components/icons";
import { LocalTime } from "../_components/local-time";
import { requireAdmin, services } from "../_server";
import { AppStatus } from "./status";
import "./apps.css";

export const metadata: Metadata = { title: "Aplicativos" };

type Admin = NonNullable<Awaited<ReturnType<typeof requireAdmin>>>;

const pageHref = (cursor?: string) => cursor ? `/admin/apps?cursor=${encodeURIComponent(cursor)}` : "/admin/apps";

async function Apps({ admin, cursor }: { admin: Admin; cursor?: string }) {
  const data = await loadApps(await services(), admin.actorId, cursor);
  return (
    <>
      {data.rows.length ? (
        <div className="table-card">
          <table className="rows apps" role="table">
            <caption className="sr-only">Aplicativos</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Nome</th>
                <th role="columnheader" scope="col">Situação</th>
                <th role="columnheader" scope="col">Recursos vinculados</th>
                <th role="columnheader" scope="col">Última entrada</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {data.rows.map((row) => (
                <tr role="row" key={row.id}>
                  <th role="rowheader" scope="row"><Link href={`/admin/apps/${encodeURIComponent(row.id)}`}>{row.name}</Link></th>
                  <td role="cell" data-label="Situação"><AppStatus enabled={row.enabled} /></td>
                  <td role="cell" data-label="Recursos vinculados">{row.resources.join(", ") || "Nenhum"}</td>
                  <td role="cell" data-label="Última entrada">{row.lastSignIn ? <LocalTime value={row.lastSignIn} /> : "Nenhuma registrada"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty" role="status">
          <p>Nenhum aplicativo conectado. Um aplicativo, como um fórum ou um curso, usa o Porto para as pessoas entrarem e para saber quem tem acesso.</p>
          <Link className="button secondary" href="/admin/apps/new">Registrar o primeiro aplicativo</Link>
        </div>
      )}
      {cursor || data.nextCursor ? (
        <nav className="pages" aria-label="Páginas">
          {cursor ? <Link className="button secondary" href={pageHref()}>Voltar ao início</Link> : null}
          {data.nextCursor ? <Link className="button secondary" href={pageHref(data.nextCursor)}>Próxima página</Link> : null}
        </nav>
      ) : null}
    </>
  );
}

export default async function AppsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const cursor = typeof params.cursor === "string" && params.cursor.length <= 1024 ? params.cursor : undefined;
  const admin = await requireAdmin(pageHref(cursor));
  if (!admin) return <AccessDenied />;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Aplicativos</h1>
          <p className="lead">Onde as pessoas da comunidade entram com a conta do Porto.</p>
        </div>
        <Link className="button primary" href="/admin/apps/new"><PlusIcon /> Registrar aplicativo</Link>
      </div>
      {params.removed ? <p className="notice success" role="status">Aplicativo excluído.</p> : null}
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando aplicativos…</span></div>}>
        <Apps admin={admin} cursor={cursor} />
      </Suspense>
    </>
  );
}
