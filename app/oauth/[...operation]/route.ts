import { getRuntime } from "@/src/identity/runtime";
import { oidcOperation } from "@/src/identity/federation";
import { apiRoute } from "@/src/logging";

export const runtime = "nodejs";

const handle = apiRoute(oidcOperation, async (request) => {
  return (await getRuntime()).federation.handle(request);
});

export { handle as GET, handle as POST };
