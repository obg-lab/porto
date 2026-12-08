import { openDatabase } from "./database";
import { authConfig, databaseConfig, logoutUrls, mcpOAuthConfig } from "./env";
import { adminApi, clientRegistrationApi } from "./http";
import { createIdentity } from "./service";
import { createFederation } from "./federation";
import { log } from "../logging";

let runtime: ReturnType<typeof loadRuntime> | undefined;

async function loadRuntime() {
  log("debug", "runtime.initializing");
  const config = authConfig();
  const db = await openDatabase(databaseConfig());
  const identity = createIdentity(db, config);
  const federation = createFederation(db, { ...config, logoutUrls: logoutUrls(), mcp: mcpOAuthConfig() });
  log("info", "runtime.initialized");
  return { admin: adminApi(identity), federation, register: clientRegistrationApi(identity, federation) };
}

export function getRuntime() {
  return runtime ??= loadRuntime();
}

export async function getAdminApi() {
  return (await getRuntime()).admin;
}
