import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const DELETE = apiRoute("admin.grants.delete", async (request, { params }: Context) => {
  return (await getRuntime()).access.removeGrant(request, (await params).id);
});
