import { openDatabase } from "./database";
import { authConfig, databaseConfig } from "./env";
import { adminApi } from "./http";
import { createIdentity } from "./service";

let api: ReturnType<typeof adminApi> | undefined;

export async function getAdminApi() {
  if (!api) {
    const auth = authConfig();
    api = adminApi(createIdentity(await openDatabase(databaseConfig()), auth));
  }
  return api;
}
