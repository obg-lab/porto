// Spec 005 invitations over HTTP, with acceptance criteria 1 to 3 and 7.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { assertNoLinks, latestToken, messagesTo, serverLog, withAccounts } from "./accounts-support";
import {
  api, browser, communityAdmin, createGrant, createResource, createUser, entitlementClient, expectStatus,
  memberToken, missingId, origin, ownerId, ownerToken, signInTo, unique,
} from "./support";

const path = "/api/admin/invitations";
const address = () => `invitee-${unique()}-${unique()}@example.test`;
type Invitation = { id: string; email: string; group: string; status: string; delivery: string; expiresAt: string };

async function invite(body: Record<string, unknown>, token?: string) {
  return api("POST", path, { token: token ?? await ownerToken(), body });
}
async function created(body: Record<string, unknown>, token?: string) {
  return expectStatus(await invite(body, token), 201, undefined, "invite").invitation as Invitation;
}
async function all(query: Record<string, string>, token: string) {
  const items: Invitation[] = [];
  let cursor: string | null = null;
  do {
    const reply = await api("GET", `${path}?${new URLSearchParams({ ...query, ...(cursor ? { cursor } : {}) })}`, { token });
    const body: { invitations: Invitation[]; nextCursor: string | null } = expectStatus(reply, 200);
    items.push(...body.invitations);
    cursor = body.nextCursor;
  } while (cursor);
  return items;
}

test("an invited person accepts, signs in to an application, and has no access until it is granted", async () => {
  const email = address();
  const invitation = await created({ email: ` ${email.toUpperCase()} ` });
  assert.deepEqual(Object.keys(invitation).sort(), ["createdAt", "delivery", "email", "expiresAt", "group", "id", "status"]);
  assert.deepEqual([invitation.email, invitation.group, invitation.status, invitation.delivery],
    [email, "member", "pending", "sent"]);
  const [message] = await messagesTo(email, "invitation");
  assert.ok(message.text.includes(`${origin}/invite?token=`), "the link uses the configured origin");

  const password = randomBytes(18).toString("base64url");
  const token = await latestToken(email, "invitation");
  const results = await Promise.all([0, 1].map(() => withAccounts(({ invitations }) =>
    invitations.accept(token, { name: "Invited Person", password }))));
  assert.deepEqual(results.map((result) => result.status).sort(), ["invalid", "ok"]);

  const resource = await createResource();
  const client = await entitlementClient([resource.id]);
  const session = browser({ email, password });
  const before = await signInTo(session, client);
  assert.deepEqual(before.claims.entitlements, []);
  await createGrant(resource.id, { userId: before.claims.sub! });
  assert.deepEqual((await signInTo(session, client)).claims.entitlements, [resource.key]);

  const listed = await all({ status: "accepted" }, await ownerToken());
  assert.ok(listed.some((item) => item.id === invitation.id));
  const history = await api("GET", "/api/admin/auth-events?category=account&limit=100", { token: await ownerToken() });
  const events = expectStatus(history, 200).events as { type: string; details: Record<string, string> }[];
  assert.deepEqual(events.filter((event) => event.details.invitationId === invitation.id).map((event) => event.type).sort(),
    ["invitation_accepted", "invitation_sent"]);
  await assertNoLinks(JSON.stringify(listed), JSON.stringify(history.body), await serverLog());
});

test("creating, resending and canceling answer as documented, and only the newest link works", async () => {
  const token = await ownerToken();
  const email = address();
  const invitation = await created({ email, group: "member" });
  const first = await latestToken(email, "invitation");
  expectStatus(await invite({ email }), 409, "invitation_pending");
  expectStatus(await invite({ email: (await createUser()).email }), 409, "email_in_use");
  for (const body of [{}, { email: "not-an-email" }, { email, group: "admin" }, { email, extra: true }, "{"]) {
    expectStatus(await invite(body as Record<string, unknown>), 400, "invalid_input");
  }

  const resent = await api("POST", `${path}/${invitation.id}/deliveries`, { token });
  expectStatus(resent, 201);
  assert.equal(resent.body.invitation.delivery, "sent");
  assert.ok(resent.body.invitation.expiresAt > invitation.expiresAt);
  const second = await latestToken(email, "invitation");
  assert.notEqual(second, first);
  assert.deepEqual(await withAccounts(({ invitations }) => invitations.open(first)), { status: "invalid" });

  expectStatus(await api("DELETE", `${path}/${invitation.id}`, { token }), 204);
  expectStatus(await api("DELETE", `${path}/${invitation.id}`, { token }), 204);
  assert.deepEqual(await withAccounts(({ invitations }) => invitations.open(second)), { status: "invalid" });
  expectStatus(await api("POST", `${path}/${invitation.id}/deliveries`, { token }), 409, "invitation_closed");
  assert.ok((await all({ status: "canceled" }, token)).some((item) => item.id === invitation.id));
  expectStatus(await api("DELETE", `${path}/${missingId}`, { token }), 404, "invitation_not_found");
  expectStatus(await api("POST", `${path}/${missingId}/deliveries`, { token }), 404, "invitation_not_found");
  await assertNoLinks(JSON.stringify(resent.body), await serverLog());
});

test("the routes need an administrator, and only an owner handles owner invitations", async () => {
  const admin = await communityAdmin();
  const forOwner = await created({ email: address(), group: "owner" });
  const operations = [
    ["GET", path], ["POST", path], ["POST", `${path}/${forOwner.id}/deliveries`], ["DELETE", `${path}/${forOwner.id}`],
  ] as const;
  const stale = await memberToken();
  for (const [method, url] of operations) {
    const body = method === "POST" && url === path ? { email: address() } : undefined;
    expectStatus(await api(method, url, { body }), 401, "unauthorized");
    expectStatus(await api(method, url, { token: "not-a-token", body }), 401, "unauthorized");
    expectStatus(await api(method, url, { token: stale, body }), 403, "forbidden");
  }
  expectStatus(await invite({ email: address(), group: "owner" }, admin.token), 403, "forbidden");
  expectStatus(await api("POST", `${path}/${forOwner.id}/deliveries`, { token: admin.token }), 404, "invitation_not_found");
  expectStatus(await api("DELETE", `${path}/${forOwner.id}`, { token: admin.token }), 404, "invitation_not_found");
  assert.ok(!(await all({}, admin.token)).some((item) => item.group === "owner"));
  const history = await api("GET", "/api/admin/auth-events?category=account&limit=100", { token: admin.token });
  assert.ok(!JSON.stringify(expectStatus(history, 200)).includes(forOwner.id), "owner invitation in the history");

  // An administrative invitation stops working when its inviter loses the permission.
  const email = address();
  await created({ email, group: "community_admin" }, admin.token);
  const token = await latestToken(email, "invitation");
  expectStatus(await api("PATCH", `/api/admin/users/${admin.id}`, { token: await ownerToken(), body: { group: "member" } }), 200);
  const accepted = await withAccounts(({ invitations }) =>
    invitations.accept(token, { name: "Too late", password: randomBytes(18).toString("base64url") }));
  assert.deepEqual(accepted, { status: "invalid" });
  assert.ok(await ownerId());
});

test("the list filters by status and pages without repeating", async () => {
  const token = await ownerToken();
  const ids = [];
  for (let index = 0; index < 3; index++) ids.push((await created({ email: address() })).id);
  const pending = await all({ status: "pending", limit: "1" }, token);
  assert.equal(new Set(pending.map((item) => item.id)).size, pending.length);
  for (const id of ids) assert.ok(pending.some((item) => item.id === id));
  assert.ok(pending.every((item) => item.status === "pending"));
  for (const query of ["status=open", "limit=0", "limit=101", "cursor=nonsense", "status=pending&status=expired", "other=1"]) {
    expectStatus(await api("GET", `${path}?${query}`, { token }), 400, "invalid_input");
  }
});
