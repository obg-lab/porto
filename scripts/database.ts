import { loadEnvConfig } from "@next/env";
import { migrate as migrateLocal } from "drizzle-orm/libsql/migrator";
import { migrate as migrateTurso } from "drizzle-orm/tursodatabase-serverless/migrator";
import { purgeInvitations } from "../src/accounts/invitations";
import { openLocalDatabase, openTursoDatabase } from "../src/identity/database";
import { purgeHistory } from "../src/history/service";
import { authConfig, databaseConfig, historyRetentionDays, logoutUrls, seedCredentials } from "../src/identity/env";
import { createFederation } from "../src/identity/federation";
import { createIdentity } from "../src/identity/service";

async function main() {
  const command = process.argv[2];
  if (command !== "migrate" && command !== "seed" && command !== "purge-history" && command !== "reset-owner-mfa") {
    throw new Error("Expected migrate, seed, purge-history, or reset-owner-mfa.");
  }
  // `pnpm owner:reset-mfa --email <address>`
  const email = command === "reset-owner-mfa" && process.argv[3] === "--email" ? process.argv[4] : undefined;
  if (command === "reset-owner-mfa" && !email) throw new Error("Missing or invalid --email <owner address>.");
  loadEnvConfig(process.cwd());
  // Read before connecting, so a wrong period changes nothing.
  const retentionDays = command === "purge-history" ? historyRetentionDays() : 0;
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
    } else if (command === "reset-owner-mfa") {
      const auth = authConfig();
      const federation = createFederation(connection.db, { ...auth, logoutUrls: logoutUrls() });
      const identity = createIdentity(connection.db, auth, { onSessionEnd: federation.prepareSessionEnd });
      const result = await identity.resetOwnerMfa(email!);
      console.log({
        reset: "Second factor removed. The owner signs in with the password and sets it up again.",
        not_enabled: "This owner has no second factor; nothing changed.",
        not_an_owner: "No owner account has this email; nothing changed.",
      }[result]);
      if (result === "not_an_owner") process.exitCode = 1;
    } else if (command === "purge-history") {
      const events = await purgeHistory(connection.db, retentionDays);
      const invitations = await purgeInvitations(connection.db, retentionDays);
      console.log(`Deleted ${events} history events and ${invitations} closed invitations older than ${retentionDays} days.`);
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
