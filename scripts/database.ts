import { loadEnvConfig } from "@next/env";
import { migrate as migrateLocal } from "drizzle-orm/libsql/migrator";
import { migrate as migrateTurso } from "drizzle-orm/tursodatabase-serverless/migrator";
import { openLocalDatabase, openTursoDatabase } from "../src/identity/database";
import { authConfig, databaseConfig, seedCredentials } from "../src/identity/env";
import { createIdentity } from "../src/identity/service";

async function main() {
  const command = process.argv[2];
  if (command !== "migrate" && command !== "seed") throw new Error("Expected migrate or seed.");
  loadEnvConfig(process.cwd());
  const config = databaseConfig();
  const connection = config.url.startsWith("file:")
    ? { kind: "local" as const, db: await openLocalDatabase(config.url) }
    : { kind: "turso" as const, db: openTursoDatabase(config) };
  try {
    if (command === "migrate") {
      const options = { migrationsFolder: "drizzle" };
      if (connection.kind === "local") await migrateLocal(connection.db, options);
      else await migrateTurso(connection.db, options);
      console.log("Database migrations applied.");
    } else {
      const created = await createIdentity(connection.db, authConfig()).seed(seedCredentials);
      console.log(created ? "Initial owner created." : "An owner already exists; no changes made.");
    }
  } finally {
    await connection.db.$client.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error && error.message.startsWith("Missing or invalid ")
    ? error.message
    : "Database command failed. Check the connection and run migrations before seeding.";
  console.error(message);
  process.exitCode = 1;
});
