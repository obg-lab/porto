import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/tursodatabase-serverless";
import { drizzleLogger, log } from "../logging";

const options = { jit: false, paramsInErrors: false, logger: drizzleLogger };

export async function openLocalDatabase(url: string) {
  const local = await import("drizzle-orm/libsql/sqlite3");
  log("debug", "database.driver_selected", { driver: "local_libsql" });
  return local.drizzle({ connection: { url }, ...options });
}

export function openTursoDatabase(connection: { url: string; authToken?: string }) {
  log("debug", "database.driver_selected", { driver: "turso_serverless" });
  return drizzle({ connection, ...options });
}

export async function openDatabase(config: { url: string; authToken?: string }): Promise<Database> {
  return config.url.startsWith("file:") ? openLocalDatabase(config.url) : openTursoDatabase(config);
}

export type Database = SQLiteAsyncDatabase<"async", unknown>;
export type WriteTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
