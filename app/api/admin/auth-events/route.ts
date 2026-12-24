import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("admin.auth_events.list", async (request) => {
  return (await getRuntime()).history.list(request);
});
