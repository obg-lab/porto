import { getRuntime } from "@/src/identity/runtime";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; userId: string }> };

export const PUT = apiRoute("admin.member_groups.members.add", async (request, { params }: Context) => {
  const { id, userId } = await params;
  return (await getRuntime()).access.addMember(request, id, userId);
});

export const DELETE = apiRoute("admin.member_groups.members.remove", async (request, { params }: Context) => {
  const { id, userId } = await params;
  return (await getRuntime()).access.removeMember(request, id, userId);
});
