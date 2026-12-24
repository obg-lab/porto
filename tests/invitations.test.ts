// Spec 005 invitations against real libSQL, with two instances sharing the database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { and, eq } from "drizzle-orm";
import { purgeInvitations } from "../src/accounts/invitations";
import { accountAttempt, accountLink, invitation, user } from "../src/identity/schema";
import { emails, failure, fixture, password } from "./accounts-support";

const invitee = "bruna@example.test";
const person = { name: "Bruna", password };
const invalid = { status: "invalid" };

test("an invited person accepts once, gets a verified account with no grants, and may then sign in", async (t) => {
  const porto = await fixture(t);
  const created = await porto.invitations.create(porto.ids.owner, { email: invitee, group: "member" });
  assert.deepEqual(Object.keys(created).sort(), ["createdAt", "delivery", "email", "expiresAt", "group", "id", "status"]);
  assert.equal(created.status, "pending");
  assert.equal(created.delivery, "sent");
  assert.ok(Math.abs(Date.parse(created.expiresAt) - Date.now() - 7 * 86_400_000) < 60_000);

  const token = await porto.token("invitation", invitee);
  const [message] = await porto.outboxMessages();
  assert.ok(message.text.includes(`http://localhost:3000/invite?token=${token}`));
  for (let opening = 0; opening < 2; opening++) {
    assert.deepEqual(await porto.invitations.open(token), { status: "ok", email: invitee, community: "Porto" });
  }
  assert.deepEqual(await porto.invitations.accept(token, { name: " ", password: "short" }),
    { status: "invalid_input", fields: ["name", "password"] });

  assert.deepEqual(await porto.invitations.accept(token, person), { status: "ok", email: invitee });
  const account = (await porto.db.select().from(user).where(eq(user.email, invitee)).get())!;
  assert.equal(account.name, "Bruna");
  assert.equal(account.group, "member");
  assert.equal(account.emailVerified, true);
  await porto.signIn(invitee);
  assert.deepEqual(await porto.invitations.accept(token, person), invalid);
  assert.deepEqual(await porto.invitations.open(token), invalid);
  const { invitations } = await porto.invitations.list(porto.ids.owner, {});
  assert.equal(invitations[0].status, "accepted");

  const events = (await porto.events()).filter((event) => event.type.startsWith("invitation_"));
  assert.deepEqual(events.map((event) => [event.type, event.outcome, event.accountId, event.actorId]), [
    ["invitation_sent", "success", null, porto.ids.owner],
    ["invitation_accepted", "success", account.id, null],
  ]);
  assert.ok(!JSON.stringify(events).includes(token) && !JSON.stringify(events).includes(invitee));
});

test("two simultaneous acceptances on two instances create one account", async (t) => {
  const porto = await fixture(t);
  await porto.invitations.create(porto.ids.owner, { email: invitee, group: "member" });
  const token = await porto.token("invitation", invitee);
  const results = await Promise.all([porto.one, porto.two].map((on) => on.invitations.accept(token, person)));
  assert.deepEqual(results.map((result) => result.status).sort(), ["invalid", "ok"]);
  assert.equal((await porto.db.select().from(user).where(eq(user.email, invitee))).length, 1);
});

test("an address with an account or a pending invitation is refused, also under concurrency", async (t) => {
  const porto = await fixture(t);
  const { owner } = porto.ids;
  assert.equal((await failure(porto.invitations.create(owner, { email: emails.member, group: "member" }))).code, "email_in_use");
  const results = await Promise.all([porto.one, porto.two].map((on) =>
    on.invitations.create(owner, { email: invitee, group: "member" }).then(() => "ok", (error) => error.code)));
  assert.deepEqual(results.sort(), ["invitation_pending", "ok"]);
  // Another account takes the address first: the link is then like any other that does not work.
  const token = await porto.token("invitation", invitee);
  await porto.identity.create(owner, { name: "Other", email: invitee, password, group: "member" });
  assert.deepEqual(await porto.invitations.open(token), invalid);
  assert.deepEqual(await porto.invitations.accept(token, person), invalid);
});

test("a resend replaces the link, a cancel and an expiry end it", async (t) => {
  const porto = await fixture(t);
  const { owner } = porto.ids;
  const { id } = await porto.invitations.create(owner, { email: invitee, group: "member" });
  const first = await porto.token("invitation", invitee);
  await porto.db.update(invitation).set({ expiresAt: new Date(Date.now() - 1) });
  await porto.db.update(accountLink).set({ expiresAt: new Date(Date.now() - 1) });
  assert.deepEqual(await porto.invitations.open(first), invalid);
  assert.equal((await porto.invitations.list(owner, { status: "expired" })).invitations[0].id, id);

  const resent = await porto.invitations.resend(owner, id);
  assert.equal(resent.status, "pending");
  const second = await porto.token("invitation", invitee);
  assert.notEqual(second, first);
  assert.deepEqual(await porto.invitations.accept(first, person), invalid);
  await porto.invitations.resend(owner, id);
  assert.deepEqual(await porto.invitations.accept(second, person), invalid, "replaced");

  const third = await porto.token("invitation", invitee);
  await porto.invitations.cancel(owner, id);
  await porto.invitations.cancel(owner, id);
  assert.deepEqual(await porto.invitations.accept(third, person), invalid);
  assert.equal((await failure(porto.invitations.resend(owner, id))).code, "invitation_closed");
  assert.equal((await porto.events()).filter((event) => event.type === "invitation_canceled").length, 1);
  assert.equal((await porto.db.select().from(user).where(eq(user.email, invitee))).length, 0);

  // An expired invitation does not block a new one, and cannot come back to compete with it.
  const old = await porto.invitations.create(owner, { email: "carla@example.test", group: "member" });
  await porto.db.update(invitation).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(invitation.id, old.id));
  await porto.invitations.create(owner, { email: "carla@example.test", group: "member" });
  assert.equal((await failure(porto.invitations.resend(owner, old.id))).code, "invitation_pending");
});

test("only an owner handles owner invitations, and members handle none", async (t) => {
  const porto = await fixture(t);
  const { owner, admin, member } = porto.ids;
  const forOwner = await porto.invitations.create(owner, { email: invitee, group: "owner" });
  assert.equal((await failure(porto.invitations.create(admin, { email: "x@example.test", group: "owner" }))).code, "forbidden");
  assert.deepEqual((await porto.invitations.list(admin, {})).invitations, []);
  for (const refused of [porto.invitations.resend(admin, forOwner.id), porto.invitations.cancel(admin, forOwner.id)]) {
    assert.equal((await failure(refused)).code, "invitation_not_found");
  }
  for (const refused of [
    porto.invitations.list(member, {}), porto.invitations.create(member, { email: "x@example.test", group: "member" }),
    porto.invitations.resend(member, forOwner.id), porto.invitations.cancel(member, forOwner.id),
  ]) assert.equal((await failure(refused)).code, "forbidden");
});

test("an administrative invitation needs an inviter who could still grant the role", async (t) => {
  const porto = await fixture(t);
  const { owner, admin } = porto.ids;
  const { id } = await porto.invitations.create(admin, { email: invitee, group: "community_admin" });
  await porto.invitations.create(admin, { email: "member-invite@example.test", group: "member" });
  const token = await porto.token("invitation", invitee);
  const forMember = await porto.token("invitation", "member-invite@example.test");
  await porto.identity.edit(owner, admin, { group: "member" });

  assert.deepEqual(await porto.invitations.open(token), invalid);
  assert.deepEqual(await porto.invitations.accept(token, person), invalid);
  assert.equal((await porto.invitations.accept(forMember, person)).status, "ok", "no right is needed for a member");

  // Sending it again is a new decision by whoever sends it.
  await porto.invitations.resend(owner, id);
  assert.equal((await porto.invitations.accept(await porto.token("invitation", invitee), person)).status, "ok");
});

test("the list filters by status and pages without repeating", async (t) => {
  const porto = await fixture(t);
  const { owner } = porto.ids;
  for (let index = 0; index < 5; index++) {
    await porto.invitations.create(owner, { email: `page-${index}@example.test`, group: "member" });
  }
  // Equal times must not skip or repeat an invitation.
  await porto.db.update(invitation).set({ createdAt: new Date(1_000_000) });
  const seen: string[] = [];
  let cursor: string | null | undefined;
  do {
    const page: Awaited<ReturnType<typeof porto.invitations.list>> =
      await porto.invitations.list(owner, { limit: 2, cursor: cursor ?? undefined });
    seen.push(...page.invitations.map((item) => item.email));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 5);
  assert.equal(seen.length, 5);
  assert.deepEqual((await porto.invitations.list(owner, { status: "accepted" })).invitations, []);
  assert.equal((await failure(porto.invitations.list(owner, { cursor: "!" }))).code, "invalid_input");
});

test("the installation sends 100 invitations an hour, counted across instances", async (t) => {
  const porto = await fixture(t);
  const { owner, admin } = porto.ids;
  await porto.db.insert(accountAttempt).values(Array.from({ length: 98 }, (_, index) =>
    ({ id: `seeded-${index}`, kind: "invitation_email" as const, subject: "installation", occurredAt: new Date() })));
  const results = await Promise.all([porto.one, porto.two, porto.one, porto.two].map((on, index) =>
    on.invitations.create(index % 2 ? admin : owner, { email: `limit-${index}@example.test`, group: "member" })
      .then(() => "ok", (error) => error.code)));
  assert.deepEqual(results.sort(), ["invitation_limit", "invitation_limit", "ok", "ok"]);
  assert.equal((await porto.db.select().from(invitation)).length, 2);
  const [{ id }] = await porto.db.select().from(invitation);
  const refused = await failure(porto.invitations.resend(owner, id));
  assert.equal(refused.status, 429);
  assert.ok(Number(refused.headers!["Retry-After"]) > 3500);
});

test("when sending fails or email is not configured, the invitation stays and reports it", async (t) => {
  const porto = await fixture(t);
  await porto.breakEmail();
  const failed = await porto.invitations.create(porto.ids.owner, { email: invitee, group: "member" });
  assert.equal(failed.delivery, "failed");
  assert.equal(failed.status, "pending");
  const [event] = (await porto.events()).filter((item) => item.type === "invitation_sent");
  assert.equal(event.outcome, "failure");
  await porto.signIn(emails.member);

  const unconfigured = await fixture(t, { email: { env: {} } });
  const kept = await unconfigured.invitations.create(unconfigured.ids.owner, { email: invitee, group: "member" });
  assert.equal(kept.delivery, "failed");
  assert.equal((await unconfigured.invitations.list(unconfigured.ids.owner, {})).invitations[0].delivery, "failed");
  await unconfigured.signIn(emails.member);
  assert.equal((await unconfigured.db.select().from(invitation)
    .where(and(eq(invitation.id, kept.id), eq(invitation.delivery, "failed")))).length, 1);
});

test("the purge deletes only invitations closed before the period, with their links", async (t) => {
  const porto = await fixture(t);
  const now = new Date("2026-06-01T00:00:00.000Z");
  const ago = (days: number, extra = 0) => new Date(now.getTime() - days * 86_400_000 + extra);
  const row = (id: string, more: Partial<typeof invitation.$inferInsert>) => ({
    id, email: `${id}@example.test`, group: "member" as const, inviterId: porto.ids.owner, deliveryId: id,
    delivery: "sent" as const, createdAt: ago(90), expiresAt: ago(83), ...more,
  });
  await porto.db.insert(invitation).values([
    row("accepted-old", { acceptedAt: ago(30, -1) }),
    row("canceled-old", { canceledAt: ago(30, -1) }),
    row("expired-old", { expiresAt: ago(30, -1) }),
    // The period counts from the day it closed, not from the day it was sent.
    row("accepted-recent", { acceptedAt: ago(30) }),
    row("canceled-recent", { canceledAt: ago(30) }),
    row("expired-recent", { expiresAt: ago(30) }),
    // Canceled long after it expired.
    row("canceled-after-expiry", { canceledAt: ago(1) }),
    row("pending", { expiresAt: ago(-1) }),
  ]);
  await porto.db.insert(accountLink).values(["expired-old", "pending"].map((id) => ({
    id, purpose: "invitation" as const, tokenHash: id, invitationId: id, expiresAt: ago(-1),
  })));
  assert.equal(await purgeInvitations(porto.db, 30, now), 3);
  const left = await porto.db.select({ id: invitation.id }).from(invitation);
  assert.deepEqual(left.map(({ id }) => id).sort(),
    ["accepted-recent", "canceled-after-expiry", "canceled-recent", "expired-recent", "pending"]);
  assert.deepEqual((await porto.db.select({ id: accountLink.id }).from(accountLink)).map(({ id }) => id), ["pending"]);
  assert.equal(await purgeInvitations(porto.db, 30, now), 0, "safe to run twice");
});
