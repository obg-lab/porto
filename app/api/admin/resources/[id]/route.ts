import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const GET = apiRoute("admin.resources.read", async (request, { params }: Context) => {
  return (await getRuntime()).access.getResource(request, (await params).id);
});

export const PATCH = apiRoute("admin.resources.update", async (request, { params }: Context) => {
  return (await getRuntime()).access.editResource(request, (await params).id);
});

export const DELETE = apiRoute("admin.resources.delete", async (request, { params }: Context) => {
  return (await getRuntime()).access.removeResource(request, (await params).id);
});
