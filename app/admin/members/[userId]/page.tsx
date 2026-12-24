import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { roleNames } from "@/src/admin/members";
import { loadMember } from "@/src/admin/panel";
import { emailConfig } from "@/src/email/config";
import { AccessDenied } from "../../_components/access-denied";
import { BackIcon } from "../../_components/icons";
import { LocalTime } from "../../_components/local-time";
import { OnceNotice } from "../../_components/once-notice";
import { requireAdmin, services } from "../../_server";
import { Access, Account, EmailVerification, Groups } from "./sections";

export const metadata: Metadata = { title: "Membro" };

type Admin = NonNullable<Awaited<ReturnType<typeof requireAdmin>>>;

async function Member({ admin, userId, added }: { admin: Admin; userId: string; added: boolean }) {
  const member = await loadMember(await services(), admin.actorId, userId);
  if (!member) {
    return (
      <div className="empty">
        <h1>Conta não encontrada</h1>
        <p>Ela pode ter sido excluída.</p>
        <Link className="button secondary" href="/admin/members">Voltar para membros</Link>
      </div>
    );
  }
  const { person } = member;
  const email = emailConfig();
  const self = person.id === admin.actorId;
  const roles = (["member", "community_admin", "owner"] as const)
    .filter((role) => role !== "owner" || admin.group === "owner")
    .map((role) => ({ value: role, label: roleNames[role] }));

  return (
    <>
      <h1>{person.name}</h1>
      <p className="lead">{person.email}</p>
      {added ? <OnceNotice param="added">Pessoa adicionada. Envie a senha temporária por um canal seguro.</OnceNotice> : null}
      <dl className="card facts">
        <div><dt>Papel administrativo</dt><dd>{roleNames[person.group]}</dd></div>
        <div><dt>E-mail</dt><dd>{person.emailVerified ? "Confirmado" : "Não confirmado"}</dd></div>
        <div><dt>Segundo fator</dt><dd>{person.mfaEnabled ? "Ativado" : "Não ativado"}</dd></div>
      </dl>
      {person.emailVerified ? null : <EmailVerification person={person} missing={email.provider ? null : email.variable} />}
      <Groups person={person} groups={member.groups} otherGroups={member.otherGroups} />
      <Access person={person} access={member.access} />
      <section className="card" aria-labelledby="events-title">
        <h2 id="events-title">Eventos recentes</h2>
        {member.events.length ? (
          <ol className="events">
            {member.events.map((event) => <li key={event.id}><span>{event.text}</span> <LocalTime value={event.occurredAt} /></li>)}
          </ol>
        ) : <p className="muted">Entradas e mudanças de acesso desta conta aparecem aqui.</p>}
      </section>
      <Account person={person} roles={roles} notifies={person.emailVerified && Boolean(email.provider)}
        canReset={!self && (admin.group === "owner" || person.group === "member")}
        canEdit={!(self && person.group === "owner")} canDelete={!self && (admin.group === "owner" || person.group !== "owner")} />
    </>
  );
}

export default async function MemberPage({ params, searchParams }: {
  params: Promise<{ userId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { userId } = await params;
  const admin = await requireAdmin(`/admin/members/${encodeURIComponent(userId)}`);
  if (!admin) return <AccessDenied />;
  return (
    <>
      <p><Link className="text-link" href="/admin/members"><BackIcon /> Voltar para membros</Link></p>
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando conta…</span></div>}>
        <Member admin={admin} userId={userId} added={Boolean((await searchParams).added)} />
      </Suspense>
    </>
  );
}
