import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("admin.oidc.list_clients", async (request) => {
  return (await getRuntime()).clients.list(request);
});

export const POST = apiRoute("admin.oidc.register_client", async (request) => {
  return (await getRuntime()).register(request);
});
