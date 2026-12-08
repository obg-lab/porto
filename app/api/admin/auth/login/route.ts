import { getAdminApi } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const POST = apiRoute("admin.auth.login", async (request) => {
  return (await getAdminApi()).login(request);
});
