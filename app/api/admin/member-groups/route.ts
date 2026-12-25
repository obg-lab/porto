import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

export const GET = apiRoute("admin.member_groups.list", async (request) => {
  return (await getRuntime()).access.listMemberGroups(request);
});

export const POST = apiRoute("admin.member_groups.create", async (request) => {
  return (await getRuntime()).access.createMemberGroup(request);
});
