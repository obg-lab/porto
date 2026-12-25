import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("admin.invitations.list", async (request) => {
  return (await getRuntime()).accountsApi.listInvitations(request);
});

export const POST = apiRoute("admin.invitations.create", async (request) => {
  return (await getRuntime()).accountsApi.createInvitation(request);
});
