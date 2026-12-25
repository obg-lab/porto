import { endpoint, invalidInput, json, jsonInput, noContent, parseInput } from "../http";
import type { createIdentity } from "../identity/service";
import { invitationInput, listInvitationsInput } from "./input";
import type { createInvitations } from "./invitations";
import type { createAccounts } from "./service";

function filters(request: Request) {
  const params = [...new URL(request.url).searchParams];
  if (new Set(params.map(([name]) => name)).size !== params.length) throw invalidInput("Invalid query parameters.");
  return parseInput(Object.fromEntries(params), listInvitationsInput, "Invalid query parameters.");
}

export function accountsApi(
  identity: ReturnType<typeof createIdentity>, invitations: ReturnType<typeof createInvitations>,
  accounts: ReturnType<typeof createAccounts>,
) {
  const actor = (request: Request) => identity.authenticate(request.headers.get("authorization"));
  return {
    listInvitations: endpoint(async (request: Request) => {
      const actorId = await actor(request);
      return json(await invitations.list(actorId, filters(request)));
    }),
    createInvitation: endpoint(async (request: Request) => {
      const actorId = await actor(request);
      return json({ invitation: await invitations.create(actorId, await jsonInput(request, invitationInput)) }, 201);
    }),
    resendInvitation: endpoint(async (request: Request, id: string) =>
      json({ invitation: await invitations.resend(await actor(request), id) }, 201)),
    cancelInvitation: endpoint(async (request: Request, id: string) => {
      await invitations.cancel(await actor(request), id);
      return noContent();
    }),
    sendVerification: endpoint(async (request: Request, userId: string) =>
      json({ emailVerification: await accounts.sendVerification(await actor(request), userId) }, 201)),
  };
}
