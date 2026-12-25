import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("admin.grants.list", async (request) => {
  return (await getRuntime()).access.listGrants(request);
});

export const POST = apiRoute("admin.grants.create", async (request) => {
  return (await getRuntime()).access.createGrant(request);
});
