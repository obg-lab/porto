// Spec 005 helpers. Links are read from the server's outbox. Accepting, confirming and resetting have no
// REST operation and no screen yet, so these call Porto's domain functions on the disposable database, as
// mfa-support.ts does. Nothing here prints links, tokens or passwords.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInvitations } from "../../src/accounts/invitations";
import { createAccounts } from "../../src/accounts/service";
import { createBrowserSession } from "../../src/identity/browser-session";
import type { Database } from "../../src/identity/database";
import { createFederation } from "../../src/identity/federation";
import { withDatabase } from "./mfa-support";
import { origin, setting } from "./support";

type Message = { kind: string; to: string; text: string; createdAt: string };

export async function outbox(): Promise<Message[]> {
  const dir = setting("PORTO_TEST_OUTBOX_DIR");
  const files = await readdir(dir).catch(() => [] as string[]);
  return Promise.all(files.filter((name) => name.endsWith(".json")).sort()
    .map(async (name) => JSON.parse(await readFile(join(dir, name), "utf8")) as Message));
}

export const messagesTo = async (to: string, kind: string) =>
  (await outbox()).filter((message) => message.to === to && message.kind === kind);

export const tokenIn = (message: Message) => /\?token=([0-9a-f]{64})/.exec(message.text)![1];

export async function latestToken(to: string, kind: string) {
  const message = (await messagesTo(to, kind)).at(-1);
  assert.ok(message, `no ${kind} message`);
  return tokenIn(message);
}

const email = () => ({
  env: { NODE_ENV: "test", PORTO_EMAIL_PROVIDER: "outbox", PORTO_BETTER_AUTH_URL: origin },
  outboxDir: setting("PORTO_TEST_OUTBOX_DIR"),
});

type Services = { invitations: ReturnType<typeof createInvitations>; accounts: ReturnType<typeof createAccounts> };

export function withAccounts<T>(work: (services: Services) => Promise<T>) {
  return withDatabase((db: Database) => {
    const secret = setting("PORTO_TEST_AUTH_SECRET");
    const federation = createFederation(db, { baseURL: origin, secret, ttl: 900, logoutUrls: [] });
    return work({
      invitations: createInvitations(db, { email: email() }),
      accounts: createAccounts(db, {
        secret, email: email(), browser: createBrowserSession(db, federation.readSession),
        endSessions: federation.prepareSessionEnd, recovery: { minimumMs: 1000 },
      }),
    });
  });
}

/**
 * Asks for a recovery link and returns its token. The answer does not wait for the send, and this process
 * competes with the server for the SQLite file, so wait for the message and ask again if the file was busy.
 */
export function recoveryToken(request: { email: string; oauthQuery?: string }) {
  return withAccounts(async ({ accounts }) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      assert.deepEqual(await accounts.requestPasswordRecovery(request), { status: "ok" });
      for (let waited = 0; waited < 5000; waited += 100) {
        if ((await messagesTo(request.email, "password_recovery")).length) return latestToken(request.email, "password_recovery");
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    return latestToken(request.email, "password_recovery");
  });
}

/** Nothing that was emailed, in a link or as a token, may appear in these texts. */
export async function assertNoLinks(...texts: string[]) {
  const tokens = (await outbox()).filter((message) => message.text.includes("token=")).map(tokenIn);
  assert.ok(tokens.length, "no links to look for");
  for (const text of texts) {
    assert.ok(!/token=(?!\[redacted\])/.test(text), "a link");
    for (const [index, token] of tokens.entries()) assert.ok(!text.includes(token), `token ${index}`);
  }
}

export const serverLog = () => readFile(setting("PORTO_TEST_LOG_FILE"), "utf8");
