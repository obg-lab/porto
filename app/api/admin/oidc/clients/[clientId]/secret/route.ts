import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ clientId: string }> };

export const POST = apiRoute("admin.oidc.replace_client_secret", async (request, { params }: Context) => {
  return (await getRuntime()).clients.replaceSecret(request, (await params).clientId);
});
