import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const POST = apiRoute("admin.oidc.register_client", async (request) => {
  return (await getRuntime()).register(request);
});
