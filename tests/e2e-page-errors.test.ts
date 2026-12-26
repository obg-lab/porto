import assert from "node:assert/strict";
import { test } from "node:test";
import { fromDevServer } from "./e2e/page-errors";

test("end-to-end tests ignore only the development server's own reloader", () => {
  assert.equal(fromDevServer("Failed to load chunk /_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_c8c997ce._.js from module [turbopack]/browser/dev/hmr-client/hmr-client.ts [app-client] (ecmascript, async loader)"), true);
  for (const message of [
    "Failed to load chunk /_next/static/chunks/app_account_password_tsx_1a2b3c._.js from module [project]/app/account/page.tsx",
    "Hydration failed because the server rendered text didn't match the client.",
    "hmr-client is not defined",
  ]) assert.equal(fromDevServer(message), false, message);
});
