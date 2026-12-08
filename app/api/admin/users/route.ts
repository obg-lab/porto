import { getAdminApi } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("admin.users.list", async (request) => {
  return (await getAdminApi()).list(request);
});

export const POST = apiRoute("admin.users.create", async (request) => {
  return (await getAdminApi()).create(request);
});
