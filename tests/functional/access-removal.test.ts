// Spec 004, removing access: back-channel logout to the clients that signed the member in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { after, before, test } from "node:test";
import { jwtVerify } from "jose";
import {
  addMember, api, browser, createGrant, createMemberGroup, createResource, createUser, deleteGrant,
  entitlementClient, expectStatus, keys, origin, ownerToken, setting, signInTo, userInfo,
} from "./support";

const receiverUrl = setting("PORTO_TEST_RECEIVER_URL");
const deliveries: { path: string; token: string }[] = [];
const receiver = createServer({
  key: readFileSync(setting("PORTO_TEST_TLS_KEY")), cert: readFileSync(setting("PORTO_TEST_TLS_CERT")),
}, async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const token = new URLSearchParams(Buffer.concat(chunks).toString()).get("logout_token") ?? "";
  deliveries.push({ path: request.url!, token });
  response.writeHead(request.url === "/failing" ? 500 : 204).end();
});
before(() => new Promise<void>((done) => receiver.listen(Number(new URL(receiverUrl).port), "127.0.0.1", done)));
after(() => { receiver.closeAllConnections(); receiver.close(); });

/** Notices for one account, after giving a delivery made outside the request a moment to arrive. */
async function notices(accountId: string, expected: number) {
  const mine = () => deliveries.filter(({ token }) =>
    JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub === accountId);
  for (let waited = 0; waited < 5000 && mine().length < expected; waited += 100) await new Promise((done) => setTimeout(done, 100));
  if (!expected) await new Promise((done) => setTimeout(done, 500));
  return mine();
}

async function setup() {
  const account = await createUser();
  const first = await createResource();
  const second = await createResource();
  const firstClient = await entitlementClient([first.id], { backchannelLogoutUri: `${receiverUrl}/first` });
  const secondClient = await entitlementClient([second.id], { backchannelLogoutUri: `${receiverUrl}/second` });
  return { account, first, second, firstClient, secondClient, session: browser(account) };
}

test("removing a grant notifies only the linked client, keeps the Porto session, and a later sign-out notifies again", async () => {
  const { account, first, second, firstClient, secondClient, session } = await setup();
  const grant = await createGrant(first.id, { userId: account.id });
  await createGrant(second.id, { userId: account.id });
  const signedIn = await signInTo(session, firstClient);
  await signInTo(session, secondClient);
  assert.deepEqual(await notices(account.id, 0), [], "gaining access sends no notice");

  await deleteGrant(grant.id);
  const sent = await notices(account.id, 1);
  assert.deepEqual(sent.map((item) => item.path), ["/first"]);
  const { payload } = await jwtVerify(sent[0].token, keys, { issuer: origin, audience: firstClient.id });
  assert.equal(payload.sid, signedIn.claims.sid);
  assert.ok("http://schemas.openid.net/event/backchannel-logout" in (payload.events as object));

  const again = await signInTo(session, firstClient);
  assert.equal(again.prompted, false, "the Porto session stays open");
  assert.deepEqual(again.claims.entitlements, []);
  deliveries.length = 0;
  const signedOut = await session.send("/oauth/sign-out", { method: "POST", headers: { origin } });
  assert.equal(signedOut.status, 200);
  assert.deepEqual((await notices(account.id, 2)).map((item) => item.path).sort(), ["/first", "/second"]);
});

test("no notice is sent while another grant still applies; losing the last one through the group sends it", async () => {
  const { account, first, firstClient, session } = await setup();
  const group = await createMemberGroup();
  await createGrant(first.id, { memberGroupId: group.id });
  await addMember(group.id, account.id);
  const direct = await createGrant(first.id, { userId: account.id });
  await signInTo(session, firstClient);
  await deleteGrant(direct.id);
  assert.deepEqual(await notices(account.id, 0), []);
  expectStatus(await api("DELETE", `/api/admin/member-groups/${group.id}/members/${account.id}`, { token: await ownerToken() }), 204);
  assert.deepEqual((await notices(account.id, 1)).map((item) => item.path), ["/first"]);
});

test("a failed delivery does not undo the removal", async () => {
  const account = await createUser();
  const resource = await createResource();
  const client = await entitlementClient([resource.id], { backchannelLogoutUri: `${receiverUrl}/failing` });
  const grant = await createGrant(resource.id, { userId: account.id });
  const { accessToken } = await signInTo(browser(account), client);
  await deleteGrant(grant.id);
  assert.equal((await notices(account.id, 1)).length, 1);
  const info = await userInfo(accessToken);
  assert.deepEqual(info.entitlements, []);
  assert.deepEqual((await signInTo(browser(account), client)).claims.entitlements, [], "a new sign-in");
});

test("deleting an account notifies its clients and removes its grants and memberships", async () => {
  const { account, first, firstClient, session } = await setup();
  const group = await createMemberGroup();
  await addMember(group.id, account.id);
  await createGrant(first.id, { userId: account.id });
  const { accessToken } = await signInTo(session, firstClient);
  expectStatus(await api("DELETE", `/api/admin/users/${account.id}`, { token: await ownerToken() }), 204);
  assert.deepEqual((await notices(account.id, 1)).map((item) => item.path), ["/first"]);
  const response = await fetch(`${origin}/oauth/userinfo`, { headers: { authorization: `Bearer ${accessToken}` } });
  assert.ok(response.status >= 400, "a deleted account has no UserInfo");
  const left = await api("GET", `/api/admin/grants?resourceId=${first.id}`, { token: await ownerToken() });
  assert.deepEqual(expectStatus(left, 200).grants, []);
  expectStatus(await api("DELETE", `/api/admin/member-groups/${group.id}`, { token: await ownerToken() }), 204);
});
