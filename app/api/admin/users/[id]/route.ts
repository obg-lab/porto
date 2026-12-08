import { getAdminApi } from "@/src/identity/runtime";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  return (await getAdminApi()).get(request, (await params).id);
}

export async function PATCH(request: Request, { params }: Context) {
  return (await getAdminApi()).edit(request, (await params).id);
}

export async function DELETE(request: Request, { params }: Context) {
  return (await getAdminApi()).remove(request, (await params).id);
}
