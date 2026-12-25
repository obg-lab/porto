import type { createIdentity } from "../identity/service";
import { endpoint, json, jsonInput, noContent, parseInput } from "../http";
import { changeQuery, grantFilter, grantInput, memberGroupInput, resourceEditInput, resourceInput } from "./input";
import type { createAccess } from "./service";

const query = (request: Request) => Object.fromEntries(new URL(request.url).searchParams);
const isDryRun = (request: Request) =>
  parseInput(query(request), changeQuery, "Invalid query parameters.").dryRun === "true";

export function accessApi(identity: ReturnType<typeof createIdentity>, access: ReturnType<typeof createAccess>) {
  const actor = (request: Request) => identity.authenticate(request.headers.get("authorization"));
  const membership = (change: "addMember" | "removeMember") =>
    endpoint(async (request: Request, memberGroupId: string, userId: string) => {
      const actorId = await actor(request);
      const { preview } = await access[change](actorId, memberGroupId, userId, isDryRun(request));
      return preview ? json(preview) : noContent();
    });

  return {
    listResources: endpoint(async (request: Request) =>
      json({ resources: await access.listResources(await actor(request)) })),
    getResource: endpoint(async (request: Request, id: string) =>
      json({ resource: await access.getResource(await actor(request), id) })),
    createResource: endpoint(async (request: Request) => {
      const actorId = await actor(request);
      return json({ resource: await access.createResource(actorId, await jsonInput(request, resourceInput)) }, 201);
    }),
    editResource: endpoint(async (request: Request, id: string) => {
      const actorId = await actor(request);
      return json({ resource: await access.editResource(actorId, id, await jsonInput(request, resourceEditInput)) });
    }),
    removeResource: endpoint(async (request: Request, id: string) => {
      await access.removeResource(await actor(request), id);
      return noContent();
    }),

    listMemberGroups: endpoint(async (request: Request) =>
      json({ memberGroups: await access.listMemberGroups(await actor(request)) })),
    getMemberGroup: endpoint(async (request: Request, id: string) =>
      json({ memberGroup: await access.getMemberGroup(await actor(request), id) })),
    createMemberGroup: endpoint(async (request: Request) => {
      const actorId = await actor(request);
      return json({ memberGroup: await access.createMemberGroup(actorId, await jsonInput(request, memberGroupInput)) }, 201);
    }),
    editMemberGroup: endpoint(async (request: Request, id: string) => {
      const actorId = await actor(request);
      return json({ memberGroup: await access.editMemberGroup(actorId, id, await jsonInput(request, memberGroupInput)) });
    }),
    removeMemberGroup: endpoint(async (request: Request, id: string) => {
      await access.removeMemberGroup(await actor(request), id);
      return noContent();
    }),

    listMembers: endpoint(async (request: Request, id: string) =>
      json({ users: await access.listMembers(await actor(request), id) })),
    addMember: membership("addMember"),
    removeMember: membership("removeMember"),

    listGrants: endpoint(async (request: Request) => {
      const actorId = await actor(request);
      const filter = parseInput(query(request), grantFilter, "Invalid query parameters.");
      return json({ grants: await access.listGrants(actorId, filter) });
    }),
    createGrant: endpoint(async (request: Request) => {
      const actorId = await actor(request);
      const dryRun = isDryRun(request);
      const { preview, value } = await access.createGrant(actorId, await jsonInput(request, grantInput), dryRun);
      return preview ? json(preview) : json({ grant: value }, 201);
    }),
    removeGrant: endpoint(async (request: Request, id: string) => {
      const actorId = await actor(request);
      const { preview } = await access.removeGrant(actorId, id, isDryRun(request));
      return preview ? json(preview) : noContent();
    }),

    userAccess: endpoint(async (request: Request, userId: string) =>
      json({ access: await access.userAccess(await actor(request), userId) })),
  };
}
