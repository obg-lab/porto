import type { ZodType } from "zod";
import { createInput, editInput, loginInput } from "./input";
import { type createIdentity, IdentityError } from "./service";

const headers = { "Cache-Control": "no-store" };

async function jsonInput<T>(request: Request, schema: ZodType<T>) {
  const body = await request.json().catch(() => undefined);
  const result = schema.safeParse(body);
  if (!result.success) throw new IdentityError(400, "invalid_input", "Invalid request body.");
  return result.data;
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers });
}

function endpoint<Args extends unknown[]>(run: (...args: Args) => Promise<Response>) {
  return async (...args: Args) => {
    try {
      return await run(...args);
    } catch (error) {
      if (error instanceof IdentityError) {
        return Response.json({ error: { code: error.code, message: error.message } }, {
          status: error.status,
          headers: error.code === "unauthorized" ? { ...headers, "WWW-Authenticate": "Bearer" } : headers,
        });
      }
      console.error("Unexpected administrative API failure.");
      return json({ error: { code: "internal_error", message: "Internal server error." } }, 500);
    }
  };
}

export function adminApi(identity: ReturnType<typeof createIdentity>) {
  const actor = (request: Request) => identity.authenticate(request.headers.get("authorization"));
  return {
    login: endpoint(async (request: Request) => {
      const { email, password } = await jsonInput(request, loginInput);
      return json(await identity.login(email, password));
    }),
    list: endpoint(async (request: Request) => json({ users: await identity.list(await actor(request)) })),
    get: endpoint(async (request: Request, id: string) => json({ user: await identity.get(await actor(request), id) })),
    create: endpoint(async (request: Request) => {
      const id = await actor(request);
      return json({ user: await identity.create(id, await jsonInput(request, createInput)) }, 201);
    }),
    edit: endpoint(async (request: Request, id: string) => {
      const actorId = await actor(request);
      return json({ user: await identity.edit(actorId, id, await jsonInput(request, editInput)) });
    }),
    remove: endpoint(async (request: Request, id: string) => {
      await identity.remove(await actor(request), id);
      return new Response(null, { status: 204, headers });
    }),
  };
}
