import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { migrate } from "drizzle-orm/libsql/migrator";
import { eq, sql } from "drizzle-orm";
import { openDatabase, openLocalDatabase } from "../src/identity/database";
import { queueLocalWrites } from "../src/identity/local-writes";
import { user } from "../src/identity/schema";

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

// Speaks enough of the Turso HTTP protocol to expire idle streams, as the real server does.
function tursoServer() {
  const open = new Set<string>();
  const statements: string[] = [];
  let streams = 0;
  let autocommit = true;
  const execute = (sql: string) => {
    statements.push(sql);
    if (sql.startsWith("BEGIN")) autocommit = false;
    if (sql.startsWith("COMMIT") || sql.startsWith("ROLLBACK")) autocommit = true;
  };
  return {
    statements,
    openStreams: () => open.size,
    expireIdleStreams: () => open.clear(),
    async fetch(input: string | URL | Request, init?: RequestInit) {
      const body = JSON.parse(String(init?.body));
      if (body.baton && !open.has(body.baton)) return new Response("The stream has expired due to inactivity", { status: 400 });
      const baton = body.baton ?? `stream-${++streams}`;
      open.add(baton);
      if (String(input).endsWith("/v3/cursor")) {
        execute(body.batch.steps[0].stmt.sql);
        const entries = [
          { baton }, { type: "step_begin", step: 0, cols: [] }, { type: "step_end", affected_row_count: 1 },
          ...(autocommit ? [{ type: "step_begin", step: 1, cols: [] }, { type: "step_end", affected_row_count: 0 }] : []),
        ];
        return new Response(entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      }
      const results = body.requests.map((request: { type: string; sql?: string }) => {
        if (request.type === "close") open.delete(baton);
        if (request.type === "sequence") execute(request.sql!);
        return { type: "ok", response: {
          type: request.type,
          ...(request.type === "describe" ? { result: { params: [], cols: [], is_explain: false, is_readonly: true } } : {}),
          ...(request.type === "get_autocommit" ? { is_autocommit: autocommit } : {}),
        } };
      });
      return Response.json({ baton: open.has(baton) ? baton : null, base_url: null, results });
    },
  };
}

test("remote queries survive an idle period without repeating a write", async (t) => {
  const server = tursoServer();
  t.mock.method(globalThis, "fetch", server.fetch);
  const db = await openDatabase({ url: "libsql://database.example.test", authToken: "test-database-token" });
  const operations = {
    select: () => db.select({ id: user.id }).from(user).get(),
    write: () => db.update(user).set({ name: "Ana" }).where(eq(user.id, "ana")),
    raw: () => db.all("SELECT 1"),
    transaction: () => db.transaction(async (tx) => { await tx.delete(user).where(eq(user.id, "ana")); }, { behavior: "immediate" }),
  };
  for (const operation of Object.values(operations)) await operation();
  for (const [name, operation] of Object.entries(operations)) {
    server.expireIdleStreams();
    await assert.doesNotReject(operation, `${name} after an idle period`);
  }
  assert.equal(server.statements.filter((sql) => sql.startsWith("update")).length, 2);
  assert.equal(server.statements.filter((sql) => sql.startsWith("delete")).length, 2);
});

test("remote queries leave no stream open and do not wait for each other", async (t) => {
  const server = tursoServer();
  t.mock.method(globalThis, "fetch", server.fetch);
  const db = await openDatabase({ url: "libsql://database.example.test" });
  await Promise.all([
    db.select({ id: user.id }).from(user),
    db.all("SELECT 1"),
    db.transaction(async (tx) => { await tx.select({ id: user.id }).from(user); }),
  ]);
  assert.equal(server.openStreams(), 0);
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

// drizzle-kit can propose rebuilding tables that already hold accounts and clients. Dropping one can
// cascade to every row that refers to it, so review such a migration by hand and test it with real rows.
test("migrations do not drop or rebuild existing tables", async () => {
  for (const name of await readdir("drizzle")) {
    const migration = await readFile(`drizzle/${name}/migration.sql`, "utf8");
    assert.doesNotMatch(migration, /DROP TABLE|RENAME TO|foreign_keys/i, name);
  }
});

test("local writes wait for another connection's transaction without blocking it", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "porto-busy-"));
  const url = `file:${join(directory, "test.db")}`;
  const [first, second] = [await openLocalDatabase(url), await openLocalDatabase(url)];
  t.after(async () => {
    first.$client.close();
    second.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await first.run(sql`create table entry (id integer primary key)`);
  const held = first.transaction(async (tx) => {
    await tx.run(sql`insert into entry values (1)`);
    await new Promise((done) => setTimeout(done, 150));
  }, { behavior: "immediate" });
  await Promise.all([
    held,
    second.run(sql`insert into entry values (2)`),
    second.transaction(async (tx) => { await tx.run(sql`insert into entry values (3)`); }, { behavior: "immediate" }),
  ]);
  assert.equal((await second.all(sql`select id from entry`)).length, 3);
  await assert.rejects(async () => second.run(sql`insert into entry values (3)`), "other errors are not retried");
});

test("local writes wait for another process that holds the database, such as the operator command", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "porto-process-"));
  const url = `file:${join(directory, "test.db")}`;
  const db = await openLocalDatabase(url);
  t.after(async () => {
    db.$client.close();
    await rm(directory, { recursive: true, force: true });
  });
  await db.run(sql`create table entry (id integer primary key)`);
  const holder = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createClient } from "@libsql/client";
    const transaction = await createClient({ url: ${JSON.stringify(url)} }).transaction("write");
    console.log("held");
    setTimeout(() => transaction.commit(), 300);
  `], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(holder, "exit");
  await Promise.race([once(holder.stdout, "data"), exited.then(([code]) => assert.fail(`the other process ended: ${code}`))]);
  await db.transaction(async (tx) => { await tx.run(sql`insert into entry values (1)`); }, { behavior: "immediate" });
  assert.equal((await db.all(sql`select id from entry`)).length, 1);
  await exited;
});

// Next loads the database module once for route handlers and again for Server Actions.
test("two copies of the module in one process share the write queue", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "porto-copies-"));
  const url = `file:${join(directory, "test.db")}`;
  const first = await openLocalDatabase(url);
  const require = createRequire(resolve("package.json"));
  delete require.cache[require.resolve("./src/identity/local-writes")];
  const copy = require("./src/identity/local-writes") as typeof import("../src/identity/local-writes");
  // Imported here: a static import would load native libSQL before the remote adapter test.
  const { createClient } = await import("@libsql/client");
  const second = createClient({ url });
  assert.notEqual(copy.queueLocalWrites, queueLocalWrites, "another copy of the module");
  copy.queueLocalWrites(second, url);
  t.after(async () => {
    first.$client.close();
    second.close();
    await rm(directory, { recursive: true, force: true });
  });
  await first.run(sql`create table entry (id integer primary key)`);
  await Promise.all([
    first.transaction(async (tx) => {
      await tx.run(sql`insert into entry values (1)`);
      await new Promise((done) => setTimeout(done, 150));
    }, { behavior: "immediate" }),
    second.execute("insert into entry values (2)"),
  ]);
  assert.equal((await second.execute("select id from entry")).rows.length, 2);
});
