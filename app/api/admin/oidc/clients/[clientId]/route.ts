import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ clientId: string }> };

export const GET = apiRoute("admin.oidc.read_client", async (request, { params }: Context) => {
  return (await getRuntime()).clients.get(request, (await params).clientId);
});

export const PATCH = apiRoute("admin.oidc.update_client", async (request, { params }: Context) => {
  return (await getRuntime()).clients.edit(request, (await params).clientId);
});

export const DELETE = apiRoute("admin.oidc.delete_client", async (request, { params }: Context) => {
  return (await getRuntime()).clients.remove(request, (await params).clientId);
});
