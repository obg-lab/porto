import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { type InvitationFilters, invitationsHref, parseInvitationFilters, statusNames } from "@/src/admin/invitations";
import { roleNames } from "@/src/admin/members";
import { loadInvitations } from "@/src/admin/panel";
import { emailConfig } from "@/src/email/config";
import { AccessDenied } from "../../_components/access-denied";
import { EmailNotConfigured } from "../../_components/email-not-configured";
import { PlusIcon } from "../../_components/icons";
import { OnceNotice } from "../../_components/once-notice";
import { requireAdmin, services } from "../../_server";
import { MemberTabs } from "../tabs";
import { InvitationList } from "./list";

export const metadata: Metadata = { title: "Convites" };

type Admin = NonNullable<Awaited<ReturnType<typeof requireAdmin>>>;

async function Invitations({ admin, filters }: { admin: Admin; filters: InvitationFilters }) {
  const data = await loadInvitations(await services(), admin.actorId, filters);
  const email = emailConfig();
  const { cursor, status } = filters;
  return (
    <>
      {email.provider ? null : (
        <EmailNotConfigured variable={email.variable}>
          Até lá, o Porto não envia nem reenvia convites. Cancelar continua funcionando.
        </EmailNotConfigured>
      )}
      <form key={status ?? ""} className="filters" action="/admin/members/invitations">
        <label>Situação
          <select name="status" defaultValue={status ?? ""}>
            <option value="">Todas</option>
            {Object.entries(statusNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <div className="filter-actions">
          <button type="submit" className="button secondary">Filtrar</button>
          {status ? <Link className="text-link" href="/admin/members/invitations">Limpar filtro</Link> : null}
        </div>
      </form>
      <InvitationList canSend={Boolean(email.provider)} rows={data.rows.map((row) => ({
        id: row.id, email: row.email, status: row.status, delivery: row.delivery, expiresAt: row.expiresAt,
        role: row.group === "member" ? null : roleNames[row.group],
      }))} />
      {data.rows.length ? null : (
        <div className="empty" role="status">
          <p>{status ? "Nenhum convite com esta situação." : cursor ? "Não há mais convites." : "Nenhum convite foi enviado ainda."}</p>
          {status ? <Link className="button secondary" href="/admin/members/invitations">Limpar filtro</Link> : null}
        </div>
      )}
      {cursor || data.nextCursor ? (
        <nav className="pages" aria-label="Páginas">
          {cursor ? <Link className="button secondary" href={invitationsHref({ status })}>Voltar ao início</Link> : null}
          {data.nextCursor ? <Link className="button secondary" href={invitationsHref({ status, cursor: data.nextCursor })}>Próxima página</Link> : null}
        </nav>
      ) : null}
    </>
  );
}

export default async function InvitationsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filters = parseInvitationFilters(params);
  const admin = await requireAdmin(invitationsHref(filters));
  if (!admin) return <AccessDenied />;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Membros</h1>
          <p className="lead">Acompanhe quem foi convidado e ainda não criou a conta.</p>
        </div>
        <Link className="button primary" href="/admin/members/new"><PlusIcon /> Adicionar pessoa</Link>
      </div>
      <MemberTabs current="invitations" />
      {params.invited === "sent" ? <OnceNotice param="invited">Convite enviado. O link vale por 7 dias.</OnceNotice> : null}
      {params.invited === "failed" ? (
        <OnceNotice param="invited" tone="warning">
          O convite foi criado, mas o e-mail não saiu. Use Reenviar no convite mais recente, no topo da lista.
        </OnceNotice>
      ) : null}
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando convites…</span></div>}>
        <Invitations admin={admin} filters={filters} />
      </Suspense>
    </>
  );
}
