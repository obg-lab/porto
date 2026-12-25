import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { membersHref, type MemberFilters, parseMemberFilters, roleNames } from "@/src/admin/members";
import { loadMembers } from "@/src/admin/panel";
import { groups } from "@/src/identity/groups";
import { AccessDenied } from "../_components/access-denied";
import { PlusIcon } from "../_components/icons";
import { MoreFilters } from "../_components/more-filters";
import { OnceNotice } from "../_components/once-notice";
import { requireAdmin, services } from "../_server";
import { MemberTabs } from "./tabs";

export const metadata: Metadata = { title: "Membros" };

type Admin = NonNullable<Awaited<ReturnType<typeof requireAdmin>>>;

async function Members({ admin, filters }: { admin: Admin; filters: MemberFilters }) {
  const data = await loadMembers(await services(), admin.actorId, filters);
  const { cursor, ...search } = filters;
  const filtered = Object.keys(search).length > 0;
  const roles = groups.filter((group) => admin.group === "owner" || group !== "owner");

  return (
    <>
      <form key={membersHref(search)} className="filters" action="/admin/members" role="search">
        <label className="search">Buscar por nome ou e-mail
          <input type="search" name="q" defaultValue={filters.q} maxLength={254} />
        </label>
        <MoreFilters active={Object.keys(search).filter((name) => name !== "q").length}>
          <label>Papel administrativo
            <select name="group" defaultValue={filters.group ?? ""}>
              <option value="">Todos</option>
              {roles.map((role) => <option key={role} value={role}>{role === "member" ? "Sem papel administrativo" : roleNames[role]}</option>)}
            </select>
          </label>
          <label>Grupo de membros
            <select name="memberGroupId" defaultValue={filters.memberGroupId ?? ""}>
              <option value="">Todos</option>
              {data.groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select>
          </label>
          <label>Recurso liberado
            <select name="resourceId" defaultValue={filters.resourceId ?? ""}>
              <option value="">Todos</option>
              {data.resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
            </select>
          </label>
          <label>Concessão manual de
            <select name="directResourceId" defaultValue={filters.directResourceId ?? ""}>
              <option value="">Qualquer ou nenhuma</option>
              {data.resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
            </select>
          </label>
          <label>Acesso
            <select name="access" defaultValue={filters.access ?? ""}>
              <option value="">Todos</option>
              <option value="none">Sem nenhum acesso</option>
            </select>
          </label>
        </MoreFilters>
        <div className="filter-actions">
          <button type="submit" className="button secondary">Filtrar</button>
          {filtered ? <Link className="text-link" href="/admin/members">Limpar filtros</Link> : null}
        </div>
      </form>

      {data.rows.length ? (
        <>
          <div className="table-card">
            <table className="rows people" role="table">
              <caption className="sr-only">Contas</caption>
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col">Nome</th>
                  <th role="columnheader" scope="col">Papel administrativo</th>
                  <th role="columnheader" scope="col">Grupos de membros</th>
                  <th role="columnheader" scope="col">Segundo fator</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {data.rows.map((row) => (
                  <tr role="row" key={row.id}>
                    <th role="rowheader" scope="row">
                      <Link href={`/admin/members/${row.id}`}>{row.name}</Link>
                      <span className="muted">{row.email}</span>
                    </th>
                    <td role="cell" data-label="Papel administrativo" data-empty={row.role === roleNames.member || undefined}>{row.role}</td>
                    <td role="cell" data-label="Grupos de membros" data-empty={!row.groups.length || undefined}>{row.groups.join(", ") || "Nenhum"}</td>
                    <td role="cell" data-label="Segundo fator">{row.mfaEnabled ? "Ativado" : "Não ativado"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" role="status">{data.rows.length === 1 ? "1 conta nesta página" : `${data.rows.length} contas nesta página`}</p>
          {!filtered && !cursor && data.rows.length === 1 && !data.nextCursor
            ? <p>Só há a sua conta por aqui. Adicione a primeira pessoa para dar acesso a ela.</p> : null}
        </>
      ) : (
        <div className="empty" role="status">
          <p>Nenhuma conta corresponde à busca e aos filtros.</p>
          <Link className="button secondary" href="/admin/members">Limpar filtros</Link>
        </div>
      )}

      {cursor || data.nextCursor ? (
        <nav className="pages" aria-label="Páginas">
          {cursor ? <Link className="button secondary" href={membersHref(search)}>Voltar ao início</Link> : null}
          {data.nextCursor ? <Link className="button secondary" href={membersHref({ ...search, cursor: data.nextCursor })}>Próxima página</Link> : null}
        </nav>
      ) : null}
    </>
  );
}

export default async function MembersPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filters = parseMemberFilters(params);
  const admin = await requireAdmin(membersHref(filters));
  if (!admin) return <AccessDenied />;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Membros</h1>
          <p className="lead">Encontre pessoas e confira de onde vêm seus acessos.</p>
        </div>
        <Link className="button primary" href="/admin/members/new"><PlusIcon /> Adicionar pessoa</Link>
      </div>
      <MemberTabs current="accounts" />
      {params.removed ? <OnceNotice param="removed">Conta excluída.</OnceNotice> : null}
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando contas…</span></div>}>
        <Members admin={admin} filters={filters} />
      </Suspense>
    </>
  );
}
