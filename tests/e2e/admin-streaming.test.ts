// Hydration when the server's content or a component's code arrives late, as it does on Azion. The delay is
// forced here because `next dev` on the same machine rarely shows it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { type Harness, panelHarness } from "./admin-support";

let domain: Harness;
let page: Page;

before(async () => {
  domain = await panelHarness(process.env);
  page = await domain.signedIn(await domain.person("Rita Prado", "owner"), { secondFactor: true });
});
after(() => domain?.close());

const paths = [
  "/admin", "/admin/members", "/admin/members/new", "/admin/access", "/admin/access/resources/new", "/admin/apps/new",
  "/admin/history", "/admin/security",
];

test("panel pages hydrate without rebuilding when code arrives late", async () => {
  // Only the panel's own components wait; React and Next start hydrating without them. Each round delays
  // the files in a different order, because the shell, the page and its form can each be the late one.
  let round = 0;
  await page.context().route(/_next\/static\/chunks\/.*(app_admin|app_sso|ui-sdk).*\.js/, async (route) => {
    const sum = [...route.request().url()].reduce((total, letter) => total + letter.charCodeAt(0), 0);
    await new Promise((done) => setTimeout(done, ((sum + round * 2) % 7) * 100));
    await route.continue();
  });
  const failures: string[] = [];
  for (; round < 6; round++) {
    await Promise.all(paths.map(async (path) => {
      const tab = await page.context().newPage();
      const failed = (text: string) => { if (/hydrat|#418/i.test(text)) failures.push(`${path}, round ${round}: ${text.slice(0, 90)}`); };
      tab.on("pageerror", (error) => failed(error.message));
      tab.on("console", (message) => { if (message.type() === "error") failed(message.text()); });
      await domain.visit(tab, path);
      await tab.close();
    }));
  }
  assert.deepEqual(failures, []);
});
