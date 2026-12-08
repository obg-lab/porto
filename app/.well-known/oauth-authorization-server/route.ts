import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("oauth.discovery", async (request) => {
  return (await getRuntime()).federation.oauthDiscovery(request);
});
