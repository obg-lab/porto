import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/tursodatabase-serverless";
import { type Config, Connection, Session, Statement } from "@tursodatabase/serverless";
import { drizzleLogger, log } from "../logging";
import { queueLocalWrites } from "./local-writes";

const options = { jit: false, paramsInErrors: false, logger: drizzleLogger };

export async function openLocalDatabase(url: string) {
  const local = await import("drizzle-orm/libsql/sqlite3");
  log("debug", "database.driver_selected", { driver: "local_libsql" });
  // Writes of this process are queued below. The timeout is for another process on the same file, such as
  // `pnpm owner:reset-mfa` or the history purge while Porto runs.
  const db = local.drizzle({ connection: { url, timeout: 5000 }, ...options });
  queueLocalWrites(db.$client, url);
  return db;
}

const noLock = { acquire: async () => {}, release: () => {} };

// The driver reuses one server stream between queries, and the server closes a stream after a few
// idle seconds, so the next query on a warm instance fails. Give each query its own stream instead.
// Do not retry: a failed request may already have written. Transactions already use their own stream.
class StreamPerQueryConnection extends Connection {
  constructor(private readonly settings: Config) {
    super(settings);
  }

  private async query<T>(sql: string, work: (statement: Statement) => Promise<T>) {
    const session = new Session(this.settings);
    try {
      return await work(Statement.fromSession(session, sql, undefined, noLock));
    } finally {
      await session.close();
    }
  }

  // Drizzle reads the columns from each result, so the driver's extra "describe" request is not needed.
  override async prepare(sql: string) {
    const query = this.query.bind(this);
    let raw = false;
    let safeIntegers = false;
    const configured = (statement: Statement) => statement.raw(raw).safeIntegers(safeIntegers);
    const prepared = {
      raw(enabled?: boolean) { raw = enabled !== false; return prepared; },
      safeIntegers(enabled?: boolean) { safeIntegers = enabled !== false; return prepared; },
      all: (args?: unknown) => query(sql, (statement) => configured(statement).all(args)),
      get: (args?: unknown) => query(sql, (statement) => configured(statement).get(args)),
      run: (args?: unknown) => query(sql, (statement) => configured(statement).run(args)),
    };
    return prepared as unknown as Statement;
  }

  override all(sql: string, ...args: unknown[]) {
    return this.query(sql, (statement) => statement.all(args));
  }

  override get(sql: string, ...args: unknown[]) {
    return this.query(sql, (statement) => statement.get(args));
  }

  override run(sql: string, ...args: unknown[]) {
    return this.query(sql, (statement) => statement.run(args));
  }
}

export function openTursoDatabase(connection: { url: string; authToken?: string }) {
  log("debug", "database.driver_selected", { driver: "turso_serverless" });
  return drizzle({ client: new StreamPerQueryConnection(connection), ...options });
}

export async function openDatabase(config: { url: string; authToken?: string }): Promise<Database> {
  return config.url.startsWith("file:") ? openLocalDatabase(config.url) : openTursoDatabase(config);
}

export type Database = SQLiteAsyncDatabase<"async", unknown>;
export type WriteTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
