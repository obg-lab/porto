import { getAdminApi } from "@/src/identity/runtime";

export const runtime = "nodejs";

export function POST(request: Request) {
  return getAdminApi().login(request);
}
