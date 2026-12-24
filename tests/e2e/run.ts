// `tsx tests/e2e/run.ts [file filter...]`: browser tests against one disposable Porto from the functional harness.
// Requires openssl, Chromium for Playwright and, for the MCP file, azion and a fastmcp-oauth checkout.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { startPorto } from "../functional/server";
import { freePort } from "./support";

const directory = "tests/e2e";

async function main() {
  const files = (await readdir(directory)).filter((file) => file.endsWith(".test.ts"));
  const names = process.argv.slice(2);
  const selected = files.filter((file) => !names.length || names.some((name) => file.includes(name)));
  if (!selected.length) throw new Error("No end-to-end test file matches.");

  const started = performance.now();
  const porto = await startPorto({ mcpResource: `http://localhost:${await freePort()}/mcp` });
  console.log(`# Porto ready in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  try {
    const tests = spawn(process.execPath, ["--import", "tsx", "--test", ...selected.map((file) => join(directory, file))], {
      stdio: "inherit", env: { ...process.env, ...porto.testEnvironment },
    });
    const [code] = await once(tests, "exit");
    process.exitCode = code ?? 1;
  } finally {
    await porto.stop();
    console.log(`# end-to-end run took ${((performance.now() - started) / 1000).toFixed(1)} s`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
