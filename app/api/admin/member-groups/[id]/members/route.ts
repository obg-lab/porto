import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const GET = apiRoute("admin.member_groups.members.list", async (request, { params }: Context) => {
  return (await getRuntime()).access.listMembers(request, (await params).id);
});
