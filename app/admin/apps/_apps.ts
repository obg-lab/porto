// Server-only wiring of the Aplicativos screens.
import { createAdminApps } from "@/src/admin/apps";
import { logoutUrls, mcpOAuthConfig } from "@/src/identity/env";
import { adminSession, services } from "../_server";

export async function adminApps() {
  return createAdminApps({
    session: adminSession, services: await services(), logoutUrls: logoutUrls(), mcpResource: mcpOAuthConfig()?.resource,
  });
}
