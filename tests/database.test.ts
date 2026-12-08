import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { openDatabase, openLocalDatabase } from "../src/identity/database";

test("Drizzle's Turso serverless adapter sends the database token without loading native libSQL", async (t) => {
  const rows = [
    { baton: null },
    { type: "step_begin", step: 0, cols: [{ name: "ok", decltype: "INTEGER" }] },
    { type: "row", row: [{ type: "integer", value: "1" }] },
    { type: "step_end", affected_row_count: 0 },
    { type: "step_begin", step: 1, cols: [] },
    { type: "step_end", affected_row_count: 0 },
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    new Response(rows.map((row) => JSON.stringify(row)).join("\n") + "\n"));
  const db = await openDatabase({
    url: "libsql://database.example.test",
    authToken: "test-database-token",
  });
  assert.deepEqual(await db.all("SELECT 1 AS ok"), [{ ok: 1 }]);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://database.example.test/v3/cursor");
  assert.equal(new Headers(options?.headers).get("authorization"), "Bearer test-database-token");
  const modules = Object.keys(createRequire(resolve("package.json")).cache);
  assert.ok(!modules.some((path) => /[/\\]node_modules[/\\]libsql[/\\]/.test(path)), "remote access must not load native libSQL");
});

test("the converted migrations preserve users in a database initialized by Drizzle 0.x", async (t) => {
  const db = await openLocalDatabase("file::memory:");
  t.after(() => db.$client.close());
  const initial = await readFile("drizzle/20261207162308_identity/migration.sql", "utf8");
  await db.$client.batch([
    ...initial.split("--> statement-breakpoint"),
    "CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)",
    {
      sql: "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
      args: [createHash("sha256").update(initial).digest("hex"), 1796660588703],
    },
    "INSERT INTO user (id, name, email, created_at, updated_at) VALUES ('old', 'Existing', 'old@example.test', 0, 0)",
  ], "write");

  await migrate(db, { migrationsFolder: "drizzle" });
  await migrate(db, { migrationsFolder: "drizzle" });

  assert.deepEqual(await db.all("SELECT id FROM user"), [{ id: "old" }]);
  assert.deepEqual(await db.all("SELECT type FROM auth_events"), []);
});
