import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const DELETE = apiRoute("admin.invitations.cancel", async (request, { params }: Context) => {
  return (await getRuntime()).accountsApi.cancelInvitation(request, (await params).id);
});
