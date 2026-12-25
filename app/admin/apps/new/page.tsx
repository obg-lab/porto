import type { Metadata } from "next";
import Link from "next/link";
import { applicationResources, shownLogoutUrls } from "@/src/admin/apps";
import { logoutUrls, mcpOAuthConfig } from "@/src/identity/env";
import { AccessDenied } from "../../_components/access-denied";
import { BackIcon } from "../../_components/icons";
import { requireAdmin, services } from "../../_server";
import { AppForm } from "../form";
import "../apps.css";

export const metadata: Metadata = { title: "Registrar aplicativo" };

export default async function NewAppPage() {
  const admin = await requireAdmin("/admin/apps/new");
  if (!admin) return <AccessDenied />;
  return (
    <>
      <p><Link className="text-link" href="/admin/apps"><BackIcon /> Voltar para aplicativos</Link></p>
      <h1>Registrar aplicativo</h1>
      <p className="lead">Depois de registrar, copie o ID do cliente e o segredo para a configuração do aplicativo.</p>
      <AppForm resources={await applicationResources(await services(), admin.actorId)}
        logoutUrls={shownLogoutUrls(logoutUrls())} mcpResource={mcpOAuthConfig()?.resource ?? null} />
    </>
  );
}
