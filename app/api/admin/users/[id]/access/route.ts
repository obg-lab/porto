import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const GET = apiRoute("admin.users.access.read", async (request, { params }: Context) => {
  return (await getRuntime()).access.userAccess(request, (await params).id);
});
