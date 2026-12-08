import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("oidc.discovery", async (request) => {
  return (await getRuntime()).federation.discovery(request);
});
