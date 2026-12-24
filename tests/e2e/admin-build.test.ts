// A production build has no Porto environment, so no panel page may be prerendered. `next dev`, which the
// other tests use, does not show this. Builds a private copy: the checkout's .next is left alone.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const sources = [
  "app", "src", "drizzle", "public", "next.config.ts", "postcss.config.mjs", "tsconfig.json", "package.json",
];

test("the application builds without a Porto environment and renders the panel on request", { timeout: 300_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "porto-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const source of sources) await cp(join(process.cwd(), source), join(dir, source), { recursive: true });
  await run("cp", ["-al", join(process.cwd(), "node_modules"), join(dir, "node_modules")])
    .catch(() => run("cp", ["-a", join(process.cwd(), "node_modules"), join(dir, "node_modules")]));

  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !name.startsWith("PORTO_") && name !== "NODE_ENV" && name !== "NODE_OPTIONS"));
  const output = await run(process.execPath, [join(dir, "node_modules/next/dist/bin/next"), "build"], {
    cwd: dir, env: { ...env, NEXT_TELEMETRY_DISABLED: "1" } as unknown as NodeJS.ProcessEnv, maxBuffer: 32 * 1024 * 1024,
  }).then(({ stdout }) => stdout, (error: { stdout: string; stderr: string }) => {
    assert.fail(`next build failed:\n${`${error.stdout}\n${error.stderr}`.slice(-2000)}`);
  });
  // ƒ marks a route rendered on each request; ○ would be a page prerendered at build time.
  const routes = [
    "/admin", "/admin/members", "/admin/members/new", "/admin/members/invitations", "/admin/members/[userId]", "/admin/access",
    "/admin/access/resources/new", "/admin/access/resources/[resourceId]", "/admin/access/groups/new", "/admin/access/groups/[groupId]",
    "/admin/apps", "/admin/apps/new", "/admin/apps/[clientId]", "/admin/history", "/admin/security",
    "/sso/sign-in", "/sso/second-factor", "/sso/mfa/setup",
  ];
  for (const route of routes) {
    const line = output.split("\n").find((text) => text.split(/\s+/).includes(route));
    assert.ok(line?.includes("ƒ"), `${route} must be rendered on each request`);
  }
});
