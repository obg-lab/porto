import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("Bruno login reads request overrides and falls back to the active environment", async () => {
  const source = await readFile("docs/bruno/01-admin-login.bru", "utf8");
  const script = /script:pre-request \{\n([\s\S]*?)^\}/m.exec(source)?.[1];
  assert.ok(script);
  const environment: Record<string, string> = { adminEmail: "admin@example.test", adminPassword: "environment-password" };
  function loginBody(overrides: Record<string, string | number>, env = environment) {
    let result: string | undefined;
    runInNewContext(script!, {
      bru: {
        setVar() {},
        getRequestVar: (key: string) => overrides[key],
        getEnvVar: (key: string) => env[key],
      },
      req: { setBody: (body: unknown) => { result = JSON.stringify(body); } },
    });
    return JSON.parse(result!);
  }

  assert.deepEqual(loginBody({ adminEmail: "owner@example.test", adminPassword: 987654321012 }), {
    email: "owner@example.test", password: "987654321012",
  });
  assert.deepEqual(loginBody({}), { email: "admin@example.test", password: "environment-password" });
  assert.throws(() => loginBody({}, { adminEmail: "admin@example.test" }), /Configure adminEmail and adminPassword/);
});

test("the Bruno collection covers every documented administrative REST operation", async () => {
  const { paths } = JSON.parse(await readFile("docs/openapi.json", "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const expected = Object.entries(paths)
    .filter(([path]) => path.startsWith("/api/admin/"))
    .flatMap(([path, operations]) => Object.keys(operations)
      .filter((method) => ["get", "post", "put", "patch", "delete"].includes(method))
      // Parameter names differ between the two formats; their positions must not.
      .map((method) => `${method} ${path.replace(/\{[^}]+\}/g, "{}")}`));
  const files = (await readdir("docs/bruno")).filter((file) => file.endsWith(".bru"));
  const requests = await Promise.all(files.map(async (file) => {
    const source = await readFile(`docs/bruno/${file}`, "utf8");
    const operation = /^(get|post|put|patch|delete) \{\s*url: \{\{baseUrl\}\}(\S+)/m.exec(source);
    assert.ok(operation, `Invalid request in ${file}`);
    return `${operation[1]} ${operation[2].replace(/\?.*$/, "").replace(/\{\{\w+\}\}/g, "{}")}`;
  }));
  assert.deepEqual(requests.filter((item) => item.includes(" /api/admin/")).sort(), expected.sort());
});

test("Bruno login sends the second factor as a TOTP or a recovery code", async () => {
  const source = await readFile("docs/bruno/01-admin-login.bru", "utf8");
  const script = /script:pre-request \{\n([\s\S]*?)^\}/m.exec(source)![1];
  const factorOf = (adminMfaCode: string) => {
    let body: Record<string, string> = {};
    const environment: Record<string, string> = { adminEmail: "a@example.test", adminPassword: "password", adminMfaCode };
    runInNewContext(script, {
      bru: { setVar() {}, getRequestVar() {}, getEnvVar: (key: string) => environment[key] },
      req: { setBody: (value: Record<string, string>) => { body = value; } },
    });
    return { totp: body.totp, recoveryCode: body.recoveryCode };
  };
  assert.deepEqual(factorOf(" 012345 "), { totp: "012345", recoveryCode: undefined });
  assert.deepEqual(factorOf("abcde-fghij"), { totp: undefined, recoveryCode: "abcde-fghij" });
  assert.deepEqual(factorOf(""), { totp: undefined, recoveryCode: undefined });
});
