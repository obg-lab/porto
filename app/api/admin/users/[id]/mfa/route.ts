import { getAdminApi } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const DELETE = apiRoute("admin.users.mfa_reset", async (request, { params }: Context) => {
  return (await getAdminApi()).resetMfa(request, (await params).id);
});
