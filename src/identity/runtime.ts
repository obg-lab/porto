import { openDatabase } from "./database";
import { authConfig, databaseConfig, logoutUrls, mcpOAuthConfig } from "./env";
import { adminApi, clientApi, clientRegistrationApi } from "./http";
import { createIdentity } from "./service";
import { createFederation } from "./federation";
import { accessApi } from "../access/http";
import { createAccess } from "../access/service";
import { log } from "../logging";
import { historyApi } from "../history/http";
import { createHistory } from "../history/service";

let runtime: ReturnType<typeof loadRuntime> | undefined;

async function loadRuntime() {
  log("debug", "runtime.initializing");
  const config = authConfig();
  const db = await openDatabase(databaseConfig());
  const mcp = mcpOAuthConfig();
  const federation = createFederation(db, { ...config, logoutUrls: logoutUrls(), mcp });
  const identity = createIdentity(db, config, { onRemove: federation.prepareAccountRemoval });
  const access = createAccess(db, { onAccessLost: federation.notifyAccessLost, mcpResource: mcp?.resource });
  log("info", "runtime.initialized");
  return {
    admin: adminApi(identity), federation, register: clientRegistrationApi(identity, federation), clients: clientApi(identity, federation.clients),
    access: accessApi(identity, access), history: historyApi(identity, createHistory(db)),
  };
}

export function getRuntime() {
  return runtime ??= loadRuntime();
}

export async function getAdminApi() {
  return (await getRuntime()).admin;
}
