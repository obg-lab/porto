import { getAdminApi } from "@/src/identity/runtime";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return (await getAdminApi()).list(request);
}

export async function POST(request: Request) {
  return (await getAdminApi()).create(request);
}
