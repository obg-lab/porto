// Spec 004, what connected applications receive.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMember, api, browser, createGrant, createMemberGroup, createResource, createUser, deleteGrant,
  entitlementClient, expectStatus, origin, ownerToken, registerClient, signInTo, userInfo, type Client, type Browser,
} from "./support";

async function claims(session: Browser, client: Client) {
  const { claims: idToken, accessToken } = await signInTo(session, client);
  return { idToken: idToken.entitlements, userInfo: (await userInfo(accessToken)).entitlements };
}
const both = (keys: string[]) => ({ idToken: keys, userInfo: keys });

test("discovery offers the entitlements scope", async () => {
  const metadata = await (await fetch(`${origin}/.well-known/openid-configuration`)).json();
  assert.ok(metadata.scopes_supported.includes("entitlements"));
});

test("entitlements follow a direct grant, a group grant, and each revocation", async () => {
  const account = await createUser();
  const resource = await createResource();
  const client = await entitlementClient([resource.id]);
  const session = browser(account);

  assert.deepEqual(await claims(session, client), both([]), "before any grant");
  const before = await signInTo(session, client);

  const direct = await createGrant(resource.id, { userId: account.id });
  assert.deepEqual((await userInfo(before.accessToken)).entitlements, [resource.key], "UserInfo is calculated per request");
  assert.deepEqual(await claims(session, client), both([resource.key]), "after a direct grant");
  await deleteGrant(direct.id);
  assert.deepEqual((await userInfo(before.accessToken)).entitlements, [], "UserInfo right after revocation");
  assert.deepEqual(await claims(session, client), both([]), "after revoking the direct grant");

  const group = await createMemberGroup();
  await createGrant(resource.id, { memberGroupId: group.id });
  await addMember(group.id, account.id);
  assert.deepEqual(await claims(session, client), both([resource.key]), "after a group grant");
  const membership = `/api/admin/member-groups/${group.id}/members/${account.id}`;
  expectStatus(await api("DELETE", membership, { token: await ownerToken() }), 204);
  assert.deepEqual(await claims(session, client), both([]), "after leaving the group");
});

test("each client receives only the keys of its linked resources", async () => {
  const account = await createUser();
  const [forum, course, unlinked] = await Promise.all([createResource(), createResource(), createResource()]);
  for (const resource of [forum, course, unlinked]) await createGrant(resource.id, { userId: account.id });
  const forumClient = await entitlementClient([forum.id]);
  const courseClient = await entitlementClient([course.id]);
  const bare = await entitlementClient([]);
  const session = browser(account);
  assert.deepEqual(await claims(session, forumClient), both([forum.key]));
  assert.deepEqual(await claims(session, courseClient), both([course.key]));
  assert.deepEqual(await claims(session, bare), both([]));
});

test("the claim needs both the client's permission and the request", async () => {
  const account = await createUser();
  const resource = await createResource();
  await createGrant(resource.id, { userId: account.id });
  const allowed = await entitlementClient([resource.id]);
  const session = browser(account);
  const unrequested = await signInTo(session, allowed, "openid");
  assert.ok(!("entitlements" in unrequested.claims), "ID token without the requested scope");
  assert.ok(!("entitlements" in await userInfo(unrequested.accessToken)), "UserInfo without the requested scope");

  const refused = await session.authorize(await registerClient(), { scope: "openid entitlements" });
  assert.deepEqual([refused.code, refused.error], [null, "invalid_scope"]);
});

test("administrative roles and member group names are not sent", async () => {
  const account = await createUser("community_admin");
  const group = await createMemberGroup();
  await addMember(group.id, account.id);
  const { claims: idToken, accessToken } = await signInTo(browser(account), await entitlementClient([]));
  for (const received of [idToken, await userInfo(accessToken)]) {
    const text = JSON.stringify(received);
    assert.ok(!text.includes("community_admin") && !text.includes(group.name));
  }
  assert.deepEqual(idToken.entitlements, []);
});
