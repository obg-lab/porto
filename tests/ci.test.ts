// The CI gate is only as good as what it waits for.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const workflow = read(".github/workflows/ci.yml");
const jobs = [...workflow.slice(workflow.indexOf("\njobs:")).matchAll(/^ {2}([\w-]+):$/gm)].map(([, name]) => name);

test("the CI gate waits for every other job", () => {
  const needs = /\n {2}gate:[^]*?\n {4}needs: \[([^\]]+)\]/.exec(workflow)?.[1].split(",").map((name) => name.trim());
  assert.ok(jobs.length > 1);
  assert.deepEqual(needs?.sort(), jobs.filter((name) => name !== "gate").sort());
  assert.doesNotMatch(workflow, /continue-on-error/);
});

test("CI runs lint, types, the deployed build and every test script", () => {
  const scripts = Object.keys(JSON.parse(read("package.json")).scripts as object);
  for (const script of scripts.filter((name) => /^(test|lint|typecheck)/.test(name))) {
    assert.match(workflow, new RegExp(`run: pnpm ${script}( --test-shard=\\S+.*)?$`, "m"), script);
  }
  assert.match(workflow, /run: azion build --yes/);
});

test("the end-to-end shards add up to the whole suite", () => {
  const shards = /shard: \[([^\]]+)\]/.exec(workflow)![1].split(",").map(Number);
  const total = Number(/--test-shard=\$\{\{ matrix\.shard \}\}\/(\d+)/.exec(workflow)![1]);
  assert.deepEqual(shards, Array.from({ length: total }, (_, index) => index + 1));
});

test("CI checks out the MCP revision that the end-to-end test pins", () => {
  const revision = /revision = "([0-9a-f]{40})"/.exec(read("tests/e2e/mcp-access.test.ts"))![1];
  assert.ok(workflow.includes(`ref: ${revision}`));
});
