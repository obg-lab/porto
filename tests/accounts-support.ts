// Two Porto instances over one disposable database, with email written to an outbox or refused.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { decodeJwt } from "jose";
import { createInvitations } from "../src/accounts/invitations";
import { sendNotice } from "../src/accounts/mail";
import { createAccounts } from "../src/accounts/service";
import type { EmailOptions } from "../src/email";
import { createBrowserSession } from "../src/identity/browser-session";
import { openLocalDatabase } from "../src/identity/database";
import { createFederation, secondFactorPage } from "../src/identity/federation";
import { authEvents, user } from "../src/identity/schema";
import { createIdentity, IdentityError } from "../src/identity/service";
import { createFactors } from "../src/mfa/factors";
import { withSecondFactor } from "./mfa-support";

export const config = {
  baseURL: "http://localhost:3000", secret: "test-only-secret-with-more-than-32-characters", ttl: 900,
  logoutUrls: ["https://forum.example.test/logout"],
};
export const password = "test-only-password-123";
export const newPassword = "another-password-456";
export const emails = {
  owner: "owner@example.test", admin: "admin@example.test", member: "member@example.test",
  unverified: "unverified@example.test",
};

type Sent = { kind: string; to: string; text: string; html: string; subject: string };

export async function fixture(t: TestContext, options: { email?: Partial<EmailOptions>; minimumMs?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "porto-accounts-"));
  const url = `file:${join(dir, "test.db")}`;
  const outbox = join(dir, "outbox");
  const email: EmailOptions = {
    env: { NODE_ENV: "test", PORTO_EMAIL_PROVIDER: "outbox", PORTO_BETTER_AUTH_URL: config.baseURL },
    outboxDir: outbox, ...options.email,
  };
  const notices: { sub: unknown; sid: unknown }[] = [];
  const send = (async (_url: unknown, init?: RequestInit) => {
    const { sub, sid } = decodeJwt((init?.body as URLSearchParams).get("logout_token")!);
    notices.push({ sub, sid });
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  async function instance() {
    const db = await openLocalDatabase(url);
    const federation = createFederation(db, config, send);
    const identity = createIdentity(db, config, {
      onRemove: federation.prepareAccountRemoval, onSessionEnd: federation.prepareSessionEnd,
      onEmailChanged: (previous) => sendNotice("email_changed", previous, email),
    });
    const browser = createBrowserSession(db, federation.readSession);
    const invitations = createInvitations(db, { email });
    const accounts = createAccounts(db, {
      secret: config.secret, email, browser, endSessions: federation.prepareSessionEnd,
      recovery: { minimumMs: options.minimumMs ?? 300, sendTimeoutMs: 200 },
    });
    return { db, federation, identity, browser, invitations, accounts, factors: createFactors(db, config.secret) };
  }

  const one = await instance();
  await migrate(one.db, { migrationsFolder: "drizzle" });
  const two = await instance();
  t.after(async () => {
    one.db.$client.close();
    two.db.$client.close();
    await rm(dir, { recursive: true, force: true });
  });

  await one.identity.seed(() => ({ name: "Owner", email: emails.owner, password }));
  const owner = (await one.db.select({ id: user.id }).from(user).get())!.id;
  const create = async (address: string, group: "community_admin" | "member", verified = true) => {
    const { id } = await one.identity.create(owner, { name: address.split("@")[0], email: address, password, group });
    if (verified) await one.db.update(user).set({ emailVerified: true }).where(eq(user.id, id));
    return id;
  };
  const ids = {
    owner, admin: await create(emails.admin, "community_admin"), member: await create(emails.member, "member"),
    unverified: await create(emails.unverified, "member", false),
  };

  /** The messages written so far, oldest first. */
  async function outboxMessages(): Promise<Sent[]> {
    const files = await readdir(outbox).catch(() => [] as string[]);
    return Promise.all(files.filter((name) => name.endsWith(".json")).sort()
      .map(async (name) => JSON.parse(await readFile(join(outbox, name), "utf8")) as Sent));
  }
  /** The token in the newest message of a kind to an address. */
  async function token(kind: string, to: string) {
    const message = (await outboxMessages()).filter((item) => item.kind === kind && item.to === to).at(-1);
    assert.ok(message, `no ${kind} message`);
    const found = /\?token=([0-9a-f]{64})/.exec(message.text)?.[1];
    assert.ok(found, "no token in the message");
    return found;
  }
  const events = () => one.db.select().from(authEvents);
  /** Makes the outbox refuse every write, as a provider that fails. */
  async function breakEmail() {
    await rm(outbox, { recursive: true, force: true });
    await writeFile(outbox, "not a directory");
  }

  /** A Porto browser session made through the real sign-in, and the headers that carry it. */
  async function signIn(address: string, secret = password, on = one) {
    const request = new Request(`${config.baseURL}/sso/sign-in`, { method: "POST", headers: { origin: config.baseURL } });
    let response = (await on.federation.signIn(request, { email: address, password: secret, return_to: "/account" }))!;
    if (response.headers.get("location") === secondFactorPage) {
      response = await withSecondFactor(on.db, config, on.federation, address, response);
    }
    assert.ok(response.status < 400, `sign-in failed with ${response.status}`);
    return new Headers({ cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ") });
  }

  return { ...one, one, two, ids, notices, outbox, outboxMessages, token, events, breakEmail, signIn };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;

export async function failure(promise: Promise<unknown>) {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  assert.ok(error instanceof IdentityError, `expected an IdentityError, got ${error}`);
  return error;
}
