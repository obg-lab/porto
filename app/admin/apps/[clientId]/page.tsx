import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { applicationResources, loadApp, shownLogoutUrls } from "@/src/admin/apps";
import { receivedSentence } from "@/src/admin/apps-claims";
import { logoutUrls, mcpOAuthConfig } from "@/src/identity/env";
import { AccessDenied } from "../../_components/access-denied";
import { BackIcon } from "../../_components/icons";
import { LocalTime } from "../../_components/local-time";
import { requireAdmin, services } from "../../_server";
import { AppForm } from "../form";
import { Receives } from "../receives";
import { AppStatus } from "../status";
import { Credentials, Lifecycle } from "./sections";
import "../apps.css";

export const metadata: Metadata = { title: "Aplicativo" };

type Admin = NonNullable<Awaited<ReturnType<typeof requireAdmin>>>;

async function App({ admin, clientId }: { admin: Admin; clientId: string }) {
  const application = await services();
  const app = await loadApp(application, admin.actorId, clientId);
  if (!app) {
    return (
      <div className="empty">
        <h1>Aplicativo não encontrado</h1>
        <p>Ele pode ter sido excluído.</p>
        <Link className="button secondary" href="/admin/apps">Voltar para aplicativos</Link>
      </div>
    );
  }
  const resources = app.resources.map((resource) => resource.name);
  return (
    <>
      <h1>{app.name}</h1>
      <p className="row">
        <AppStatus enabled={app.enabled} />
        <span className="muted">
          {app.lastSignIn ? <>Última entrada em <LocalTime value={app.lastSignIn} /></> : "Nenhuma entrada registrada"}
          {" · "}
          <Link className="inline-link" href={`/admin/history?clientId=${encodeURIComponent(app.id)}`}>Ver no histórico</Link>
        </span>
      </p>
      {!app.enabled ? (
        <p className="notice warning">Ninguém consegue entrar neste aplicativo enquanto ele estiver desativado.</p>
      ) : null}
      <div className="card">
        <Receives headingLevel={2} mcpResource={app.mcpResource} scopes={app.scopes} resources={resources}
          sentence={receivedSentence(app.scopes, resources)} />
      </div>
      <Credentials clientId={app.id} name={app.name} />
      <section className="card" aria-labelledby="config-title">
        <h2 id="config-title">Configuração</h2>
        <AppForm key={app.id} app={app} resources={await applicationResources(application, admin.actorId)}
          logoutUrls={shownLogoutUrls(logoutUrls())} mcpResource={mcpOAuthConfig()?.resource ?? null} />
      </section>
      <Lifecycle clientId={app.id} name={app.name} enabled={app.enabled} />
    </>
  );
}

export default async function AppPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const admin = await requireAdmin(`/admin/apps/${encodeURIComponent(clientId)}`);
  if (!admin) return <AccessDenied />;
  return (
    <>
      <p><Link className="text-link" href="/admin/apps"><BackIcon /> Voltar para aplicativos</Link></p>
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando aplicativo…</span></div>}>
        <App admin={admin} clientId={clientId} />
      </Suspense>
    </>
  );
}
