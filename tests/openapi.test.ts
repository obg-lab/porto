import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";

const methods = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);

test("OpenAPI documents every explicit API route and HTTP method", async () => {
  const document = JSON.parse(await readFile("docs/openapi.json", "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const documented = Object.entries(document.paths).flatMap(([path, item]) =>
    Object.keys(item).filter((method) => methods.has(method)).map((method) => `${method} ${path}`),
  );
  const implemented = (await readdir("app/api", { recursive: true }))
    .filter((file) => file.endsWith("route.ts") && (file === "route.ts" || file.endsWith("/route.ts")));
  const operations = await Promise.all(implemented.map(async (file) => {
    const route = file.replace(/\/?route\.ts$/, "")
      .replace(/(^|\/)\([^)]+\)\//g, "$1")
      .replace(/\[([^\]]+)\]/g, "{$1}");
    const path = route ? `/api/${route}` : "/api";
    const handler = await import(`../app/api/${file}`);
    return Object.keys(handler)
      .map((method) => method.toLowerCase())
      .filter((method) => methods.has(method))
      .map((method) => `${method} ${path}`);
  }));
  assert.deepEqual(
    documented.sort(), operations.flat().sort(),
    "Update docs/openapi.json when adding, removing, or changing API operations.",
  );
});
