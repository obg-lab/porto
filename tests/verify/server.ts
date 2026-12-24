// The background process of `pnpm verify launch`: a disposable Porto and one application that signs in with it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRemoteJWKSet } from "jose";
import { createRelyingParty, relyingPartyServer } from "../../scripts/reference-relying-party.mjs";
import { startPorto } from "../functional/server";
import { privateDir, sourceRevision, writeState } from "./state";

async function main() {
  // The full directory is an argument only so that the process can be recognized.
  const run = process.argv[2];
  const revision = sourceRevision();
  const { testEnvironment: porto } = await startPorto();
  const origin = porto.PORTO_TEST_ORIGIN;
  // Porto trusts exactly this sign-out address, so the application listens there.
  const applications = await relyingPartyServer(
    { key: readFileSync(porto.PORTO_TEST_TLS_KEY), cert: readFileSync(porto.PORTO_TEST_TLS_CERT) },
    { port: Number(new URL(porto.PORTO_TEST_RECEIVER_URL).port) });
  const forum = applications.add("forum", "ok", { logoutPath: "/first", scope: "openid entitlements" });
  const home = `${forum.origin}/${forum.name}/`;
  writeState(run, {
    serverPid: process.pid, origin, revision, databaseUrl: porto.PORTO_TEST_DATABASE_URL,
    logFile: porto.PORTO_TEST_LOG_FILE, outbox: porto.PORTO_TEST_OUTBOX_DIR,
    app: { home, redirect: forum.redirectUri, logout: forum.logoutUri, protected: `${home}protected` },
    accounts: { owner: { email: porto.PORTO_TEST_OWNER_EMAIL, password: porto.PORTO_TEST_OWNER_PASSWORD } }, browsers: {},
  });

  // `connect-app` leaves here what an operator would copy from the panel into the application.
  const settings = join(privateDir(run), "app.json");
  let connected = "";
  setInterval(async () => {
    const text = existsSync(settings) ? readFileSync(settings, "utf8") : "";
    if (!text || text === connected) return;
    connected = text;
    const { clientId, clientSecret, requiredEntitlement } = JSON.parse(text) as Record<string, string>;
    const metadata = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
    const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
    Object.assign(forum, { issuer: origin, metadata, keys, clientId, clientSecret, requiredEntitlement });
    forum.party = createRelyingParty({ issuer: origin, clientId, keys });
  }, 300);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
