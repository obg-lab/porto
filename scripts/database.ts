import { loadEnvConfig } from "@next/env";
import { migrate } from "drizzle-orm/libsql/migrator";
import { openDatabase } from "../src/identity/database";
import { authConfig, databaseConfig, seedCredentials } from "../src/identity/env";
import { createIdentity } from "../src/identity/service";

async function main() {
  const command = process.argv[2];
  if (command !== "migrate" && command !== "seed") throw new Error("Expected migrate or seed.");
  loadEnvConfig(process.cwd());
  const db = openDatabase(databaseConfig());
  try {
    if (command === "migrate") {
      await migrate(db, { migrationsFolder: "drizzle" });
      console.log("Database migrations applied.");
    } else {
      const created = await createIdentity(db, authConfig()).seed(seedCredentials);
      console.log(created ? "Initial owner created." : "An owner already exists; no changes made.");
    }
  } finally {
    db.$client.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error && error.message.startsWith("Missing or invalid ")
    ? error.message
    : "Database command failed. Check the connection and run migrations before seeding.";
  console.error(message);
  process.exitCode = 1;
});
