// `pnpm test:functional [file or name filter...]`: one disposable Porto for all functional test files.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { startPorto } from "./server";

const directory = "tests/functional";

async function main() {
  const files = (await readdir(directory)).filter((file) => file.endsWith(".test.ts"));
  const filters = process.argv.slice(2);
  const flags = filters.filter((value) => value.startsWith("--"));
  const names = filters.filter((value) => !value.startsWith("--"));
  const selected = files.filter((file) => !names.length || names.some((name) => file.includes(name)));
  if (!selected.length) throw new Error("No functional test file matches.");

  const started = performance.now();
  const porto = await startPorto();
  console.log(`# Porto ready in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  try {
    const tests = spawn(process.execPath, ["--import", "tsx", "--test", ...flags, ...selected.map((file) => join(directory, file))], {
      stdio: "inherit", env: { ...process.env, ...porto.testEnvironment },
    });
    const [code] = await once(tests, "exit");
    process.exitCode = code ?? 1;
    // Next's dev server has twice answered its own 404 for routes that exist, for a whole run.
    if (code !== 0) console.log(`# server log and routes kept in ${await porto.keepEvidence()}`);
  } finally {
    await porto.stop();
    console.log(`# functional run took ${((performance.now() - started) / 1000).toFixed(1)} s`);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
