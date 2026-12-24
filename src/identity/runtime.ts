import { openDatabase } from "./database";
import { authConfig, databaseConfig, logoutUrls, mcpOAuthConfig } from "./env";
import { adminApi, clientApi, clientRegistrationApi } from "./http";
import { createIdentity } from "./service";
import { createFederation } from "./federation";
import { createFactors } from "../mfa/factors";
import { createMfa } from "../mfa/service";
import { createBrowserSession } from "./browser-session";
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
  const identity = createIdentity(db, config, {
    onRemove: federation.prepareAccountRemoval, onSessionEnd: federation.prepareSessionEnd,
  });
  const browser = createBrowserSession(db, federation.readSession);
  const mfa = createMfa(db, {
    factors: createFactors(db, config.secret), browser, federation,
    issuer: process.env.PORTO_COMMUNITY_NAME?.trim() || "Porto",
  });
  const access = createAccess(db, { onAccessLost: federation.notifyAccessLost, mcpResource: mcp?.resource });
  const history = createHistory(db);
  log("info", "runtime.initialized");
  return {
    // The panel calls the same use cases as the REST API, without HTTP.
    services: { identity, access, history, clients: { ...federation.clients, register: federation.register } },
    browser, mfa,
    admin: adminApi(identity), federation, register: clientRegistrationApi(identity, federation), clients: clientApi(identity, federation.clients),
    access: accessApi(identity, access), history: historyApi(identity, history),
  };
}

export function getRuntime() {
  return runtime ??= loadRuntime();
}

export async function getAdminApi() {
  return (await getRuntime()).admin;
}
