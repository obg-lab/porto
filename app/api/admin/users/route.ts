import { getAdminApi } from "@/src/identity/runtime";

export const runtime = "nodejs";

export function GET(request: Request) {
  return getAdminApi().list(request);
}

export function POST(request: Request) {
  return getAdminApi().create(request);
}
