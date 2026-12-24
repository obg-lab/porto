// Spec 005 events in the history (Spec 007) and in the panel's words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeEvent } from "../src/admin/events";
import { typeOptions } from "../src/admin/history";
import { eventDetails } from "../src/history/details";
import { categoryOf, historyFilter } from "../src/history/input";
import { createHistory } from "../src/history/service";
import { emails, fixture } from "./accounts-support";

const types = [
  "invitation_sent", "invitation_canceled", "invitation_accepted", "email_verified", "email_changed",
  "password_reset_requested", "password_reset", "password_changed",
] as const;

test("account events have a category, documented details, a label and words", () => {
  const account = typeOptions.find((option) => option.value === "account")!;
  assert.deepEqual(account.types.map((type) => type.value), [...types]);
  for (const type of types) {
    assert.equal(categoryOf(type), "account");
    for (const outcome of ["success", "failure", "pending"]) {
      const text = describeEvent({ type, outcome, account: { name: "Ana" }, actor: { name: "Bia" }, client: null, target: null });
      assert.ok(!text.startsWith("Evento de segurança"), `${type} has no description`);
    }
  }
  assert.deepEqual(eventDetails("invitation_sent", { invitationId: "i", group: "member", token: "no" }),
    { invitationId: "i", group: "member" });
  assert.deepEqual(eventDetails("password_reset", { token: "no" }), {});
});

test("a community_admin does not see events about owner invitations", async (t) => {
  const porto = await fixture(t);
  const { owner, admin } = porto.ids;
  const history = createHistory(porto.db);
  const forOwner = await porto.invitations.create(owner, { email: "new-owner@example.test", group: "owner" });
  const forMember = await porto.invitations.create(admin, { email: "new-member@example.test", group: "member" });
  await porto.invitations.cancel(owner, forOwner.id);
  await porto.accounts.requestPasswordRecovery({ email: emails.owner });
  await porto.accounts.requestPasswordRecovery({ email: emails.member });

  const list = async (actorId: string) =>
    (await history.list(actorId, historyFilter.parse({ category: "account" }))).events;
  const invitationsIn = (events: Awaited<ReturnType<typeof list>>) =>
    events.filter((event) => event.type.startsWith("invitation_")).map((event) => event.details.invitationId).sort();
  assert.deepEqual(invitationsIn(await list(owner)), [forMember.id, forOwner.id, forOwner.id].sort());
  const seen = await list(admin);
  assert.deepEqual(invitationsIn(seen), [forMember.id]);
  assert.deepEqual(seen.filter((event) => event.type === "password_reset_requested").map((event) => event.account!.id),
    [porto.ids.member]);
});
