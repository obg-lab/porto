import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export const GET = apiRoute("admin.member_groups.read", async (request, { params }: Context) => {
  return (await getRuntime()).access.getMemberGroup(request, (await params).id);
});

export const PATCH = apiRoute("admin.member_groups.update", async (request, { params }: Context) => {
  return (await getRuntime()).access.editMemberGroup(request, (await params).id);
});

export const DELETE = apiRoute("admin.member_groups.delete", async (request, { params }: Context) => {
  return (await getRuntime()).access.removeMemberGroup(request, (await params).id);
});
