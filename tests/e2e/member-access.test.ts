// Spec 004, acceptance criteria 1 to 3, with the reference OpenID Connect client in a real browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { createRemoteJWKSet } from "jose";
import type { Page } from "playwright";
import { createRelyingParty, relyingPartyServer } from "../../scripts/reference-relying-party.mjs";
import {
  addMember, api, createGrant, createMemberGroup, createResource, createUser, deleteGrant, entitlementClient,
  expectStatus, origin, ownerToken, setting, type User,
} from "../functional/support";
import { launchChromium, signInThrough } from "./support";

let chromium: Awaited<ReturnType<typeof launchChromium>>;
let server: Awaited<ReturnType<typeof relyingPartyServer>>;

/** A registered client of the reference application, with its own resource. */
type App = Awaited<ReturnType<typeof application>>;
async function application(name: string, logoutPath: string, behavior = "ok") {
  const resource = await createResource();
  const app = server.add(name, behavior, {
    logoutPath, scope: "openid entitlements", requiredEntitlement: resource.key,
  });
  const client = await entitlementClient([resource.id], { redirectUris: [app.redirectUri], backchannelLogoutUri: app.logoutUri });
  const metadata = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
  const keys = createRemoteJWKSet(new URL(metadata.jwks_uri));
  Object.assign(app, { issuer: origin, metadata, keys, clientId: client.id, clientSecret: client.secret });
  app.party = createRelyingParty({ issuer: origin, clientId: client.id, keys });
  return Object.assign(app, { resource });
}

let forum: App;
let course: App;
let broken: App;

before(async () => {
  // The harness allows exactly these logout addresses; the reference client serves them over HTTPS.
  const port = Number(new URL(setting("PORTO_TEST_RECEIVER_URL")).port);
  server = await relyingPartyServer({
    key: readFileSync(setting("PORTO_TEST_TLS_KEY")), cert: readFileSync(setting("PORTO_TEST_TLS_CERT")),
  }, { port });
  [forum, course, broken] = await Promise.all([
    application("forum", "/first"), application("course", "/second"),
    application("broken", "/failing", "error"),
  ]);
  chromium = await launchChromium();
});

after(async () => {
  await chromium?.close();
  server?.close();
});

/** A new account in its own browser, signing in to one application. */
async function visitor(app: App) {
  const account = await createUser();
  const { page, counter } = await chromium.session();
  const home = `${app.origin}/${app.name}/`;
  const publicPage = async () => {
    assert.equal((await page.goto(home))?.status(), 200);
    assert.equal(await page.locator("h1").textContent(), "Área pública");
  };
  return {
    account, page, counter,
    publicPage,
    async entitlements() {
      await publicPage();
      return JSON.parse(await page.locator("#entitlements").textContent() ?? "");
    },
    async signIn() {
      await publicPage();
      await signInThrough(page, () => page.getByRole("link", { name: "Entrar" }).click(), new RegExp(`^${home}$`), account);
    },
    openProtected: () => openProtected(page, app),
  };
}
type Visitor = Awaited<ReturnType<typeof visitor>>;

async function openProtected(page: Page, app: App) {
  const response = await page.goto(`${app.origin}/${app.name}/protected`);
  return { status: response?.status(), text: await page.locator("body").textContent() ?? "" };
}

async function assertOpen(user: Visitor) {
  const { status, text } = await user.openProtected();
  assert.equal(status, 200, "the protected page opens");
  assert.match(text, /Conteúdo exclusivo/);
}

async function assertDenied(user: Visitor, status: 401 | 403, context: string) {
  const page = await user.openProtected();
  assert.equal(page.status, status, context);
  assert.doesNotMatch(page.text, /Conteúdo exclusivo/, context);
}

async function eventually(check: () => boolean, what: string) {
  for (let waited = 0; !check(); waited += 100) {
    assert.ok(waited < 10_000, `timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** Criterion 1. */
async function assertSignsInWithoutAccess(user: Visitor) {
  await user.signIn();
  assert.equal(user.counter.prompts, 1, "Porto asked for credentials");
  assert.deepEqual(await user.entitlements(), [], "entitlements claim without a grant");
  await assertDenied(user, 403, "without a grant");
}

/** Criterion 3, when the logout receiver works. */
async function assertRemovalEndsSession(user: Visitor, app: App, remove: () => Promise<unknown>) {
  app.answers.length = 0;
  await remove();
  await eventually(() => app.answers.length > 0, "the logout token");
  assert.deepEqual(app.answers, [204], "the client accepted the logout token");
  await assertDenied(user, 401, "the next visit after removal has no client session");
  await user.publicPage();
  assert.equal(await user.page.locator("#entitlements").count(), 0, "signed out of the client");

  await user.signIn();
  assert.equal(user.counter.prompts, 1, "the Porto session stayed open");
  assert.deepEqual(await user.entitlements(), []);
  await assertDenied(user, 403, "after signing in again");
}

describe("member access in a browser", { concurrency: true }, () => {
  test("criteria 1, 2 and 3: no grant, a direct grant, then its removal", async () => {
    const user = await visitor(forum);
    await assertSignsInWithoutAccess(user);

    const grant = await createGrant(forum.resource.id, { userId: user.account.id });
    await user.signIn();
    assert.deepEqual(await user.entitlements(), [forum.resource.key]);
    await assertOpen(user);

    await assertRemovalEndsSession(user, forum, () => deleteGrant(grant.id));
  });

  test("criteria 1, 2 and 3: no grant, a member group with a grant, then leaving it", async () => {
    const user = await visitor(course);
    await assertSignsInWithoutAccess(user);

    const group = await createMemberGroup();
    await createGrant(course.resource.id, { memberGroupId: group.id });
    await addMember(group.id, user.account.id);
    await user.signIn();
    assert.deepEqual(await user.entitlements(), [course.resource.key]);
    await assertOpen(user);

    await assertRemovalEndsSession(user, course, async () => expectStatus(
      await api("DELETE", `/api/admin/member-groups/${group.id}/members/${user.account.id}`, { token: await ownerToken() }), 204,
    ));
  });

  test("criterion 3: with the logout receiver failing, access ends at the freshness limit", async () => {
    const user = await visitor(broken);
    const account: User = user.account;
    const grant = await createGrant(broken.resource.id, { userId: account.id });
    await user.signIn();
    await assertOpen(user);

    await deleteGrant(grant.id);
    await eventually(() => broken.deliveries.length > 0, "the delivery attempt");
    await assertOpen(user);

    // Lower the limit below the claim's age instead of waiting 60 minutes.
    broken.freshnessMs = 1;
    await assertDenied(user, 403, "once the claim is older than the freshness limit");
    assert.deepEqual(await user.entitlements(), [], "the client kept its session and read UserInfo again");
    assert.equal(broken.deliveries.length, 1, "Porto made one attempt");
  });
});
