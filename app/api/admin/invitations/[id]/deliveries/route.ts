import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const POST = apiRoute("admin.invitations.resend", async (request, { params }: Context) => {
  return (await getRuntime()).accountsApi.resendInvitation(request, (await params).id);
});
