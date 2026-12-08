import { getAdminApi } from "@/src/identity/runtime";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return (await getAdminApi()).login(request);
}
