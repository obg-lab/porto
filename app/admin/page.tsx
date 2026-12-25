import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { membersHref } from "@/src/admin/members";
import { loadOverview } from "@/src/admin/panel";
import { AccessDenied } from "./_components/access-denied";
import { CheckIcon, MinusIcon } from "./_components/icons";
import { requireAdmin, services } from "./_server";

export const metadata: Metadata = { title: { absolute: "Visão geral | Administração | Porto" } };

async function Overview({ actorId }: { actorId: string }) {
  const { steps, withoutAccess, failedSignOuts, pendingInvitations } = await loadOverview(await services(), actorId);
  const settingUp = steps.some((step) => !step.done);
  const failures = failedSignOuts && `${failedSignOuts.more ? "Mais de " : ""}${failedSignOuts.count} ${
    failedSignOuts.count === 1 ? "aviso de saída falhou" : "avisos de saída falharam"} nos últimos 7 dias`;
  const invited = pendingInvitations && (pendingInvitations.count === 1
    ? "1 convite pendente"
    : `${pendingInvitations.more ? "Mais de " : ""}${pendingInvitations.count} convites pendentes`);
  return (
    <>
      {settingUp ? (
        <section className="card" aria-labelledby="setup-title">
          <h2 id="setup-title">Configure sua comunidade</h2>
          <ol className="steps">
            {steps.map((step) => (
              <li key={step.id}>
                <span className={`status ${step.done ? "granted" : "blocked"}`}>
                  {step.done ? <CheckIcon /> : <MinusIcon />} {step.done ? "Feito" : "Falta"}<span className="sr-only">:</span>
                </span>{" "}
                {step.done ? <span>{step.label}</span> : <Link className="text-link" href={step.href}>{step.label}</Link>}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {withoutAccess || failures || invited ? (
        <section aria-labelledby="attention-title" className="attention">
          <h2 id="attention-title">Precisa de atenção</h2>
          <ul>
            {withoutAccess ? (
              <li><Link className="card" href={membersHref({ access: "none" })}>
                {withoutAccess === 1 ? "1 conta sem nenhum acesso" : `${withoutAccess} contas sem nenhum acesso`}
              </Link></li>
            ) : null}
            {invited ? <li><Link className="card" href={pendingInvitations.href}>{invited}</Link></li> : null}
            {failures ? <li><Link className="card" href={failedSignOuts.href}>{failures}</Link></li> : null}
          </ul>
        </section>
      ) : settingUp ? null : <p className="empty">Nada precisa da sua atenção agora.</p>}
    </>
  );
}

export default async function OverviewPage() {
  const admin = await requireAdmin("/admin");
  if (!admin) return <AccessDenied />;
  return (
    <>
      <h1>Visão geral</h1>
      <p className="lead">O que falta configurar e o que precisa da sua atenção.</p>
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando a visão geral…</span></div>}>
        <Overview actorId={admin.actorId} />
      </Suspense>
    </>
  );
}
