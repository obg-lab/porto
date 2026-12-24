import type { ZodType } from "zod";
import { endpoint, headers, json, jsonInput, noContent, parseInput } from "../http";
import { log, withSensitiveValues } from "../logging";
import { clientEditInput, clientInput, createInput, editInput, listClientsInput, listUsersInput, adminLoginInput } from "./input";
import type { createFederation } from "./federation";
import { type createIdentity, IdentityError } from "./service";

function queryInput<T>(request: Request, schema: ZodType<T>) {
  const params = [...new URL(request.url).searchParams];
  if (new Set(params.map(([name]) => name)).size !== params.length) {
    log("debug", "request.validation_rejected", { reason: "repeated_parameter" });
    throw new IdentityError(400, "invalid_input", "Invalid query parameters.");
  }
  return parseInput(Object.fromEntries(params), schema, "Invalid query parameters.");
}

export function adminApi(identity: ReturnType<typeof createIdentity>) {
  const actor = (request: Request) => identity.authenticate(request.headers.get("authorization"));
  return {
    login: endpoint(async (request: Request) => {
      const { email, password, totp, recoveryCode } = await jsonInput(request, adminLoginInput);
      return json(await withSensitiveValues([password, totp, recoveryCode],
        () => identity.login(email, password, { code: totp, recoveryCode })));
    }),
    list: endpoint(async (request: Request) => {
      const id = await actor(request);
      return json(await identity.list(id, queryInput(request, listUsersInput)));
    }),
    get: endpoint(async (request: Request, id: string) => json({ user: await identity.get(await actor(request), id) })),
    create: endpoint(async (request: Request) => {
      const id = await actor(request);
      const input = await jsonInput(request, createInput);
      return json({ user: await withSensitiveValues([input.password], () => identity.create(id, input)) }, 201);
    }),
    edit: endpoint(async (request: Request, id: string) => {
      const actorId = await actor(request);
      return json({ user: await identity.edit(actorId, id, await jsonInput(request, editInput)) });
    }),
    resetMfa: endpoint(async (request: Request, id: string) => {
      await identity.resetMfa(await actor(request), id);
      return noContent();
    }),
    remove: endpoint(async (request: Request, id: string) => {
      await identity.remove(await actor(request), id);
      return new Response(null, { status: 204, headers });
    }),
  };
}

export function clientRegistrationApi(identity: ReturnType<typeof createIdentity>, federation: ReturnType<typeof createFederation>) {
  return endpoint(async (request: Request) => {
    const actor = await identity.authenticate(request.headers.get("authorization"));
    return json(await federation.register(actor, await jsonInput(request, clientInput)), 201);
  });
}

export function clientApi(identity: ReturnType<typeof createIdentity>, clients: ReturnType<typeof createFederation>["clients"]) {
  const actor = (request: Request) => identity.authenticate(request.headers.get("authorization"));
  return {
    list: endpoint(async (request: Request) => {
      const actorId = await actor(request);
      return json(await clients.list(actorId, queryInput(request, listClientsInput)));
    }),
    get: endpoint(async (request: Request, clientId: string) =>
      json({ client: await clients.get(await actor(request), clientId) })),
    edit: endpoint(async (request: Request, clientId: string) => {
      const actorId = await actor(request);
      return json({ client: await clients.edit(actorId, clientId, await jsonInput(request, clientEditInput)) });
    }),
    replaceSecret: endpoint(async (request: Request, clientId: string) =>
      json(await clients.replaceSecret(await actor(request), clientId), 201)),
    remove: endpoint(async (request: Request, clientId: string) => {
      await clients.remove(await actor(request), clientId);
      return noContent();
    }),
  };
}
