import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("admin.resources.list", async (request) => {
  return (await getRuntime()).access.listResources(request);
});

export const POST = apiRoute("admin.resources.create", async (request) => {
  return (await getRuntime()).access.createResource(request);
});
