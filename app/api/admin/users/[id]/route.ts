import { getAdminApi } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const GET = apiRoute("admin.users.read", async (request, { params }: Context) => {
  return (await getAdminApi()).get(request, (await params).id);
});

export const PATCH = apiRoute("admin.users.update", async (request, { params }: Context) => {
  return (await getAdminApi()).edit(request, (await params).id);
});

export const DELETE = apiRoute("admin.users.delete", async (request, { params }: Context) => {
  return (await getAdminApi()).remove(request, (await params).id);
});
