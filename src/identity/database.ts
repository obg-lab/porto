import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "./schema";

export function openDatabase(config: { url: string; authToken?: string }) {
  return drizzle(createClient(config), { schema });
}

export type Database = ReturnType<typeof openDatabase>;
export type WriteTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
