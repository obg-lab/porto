import type { ZodType } from "zod";
import { currentRequestId, errorCategory, errorDetails, log, withSensitiveValues } from "../logging";
import { clientInput, createInput, editInput, loginInput } from "./input";
import type { createFederation } from "./federation";
import { type createIdentity, IdentityError } from "./service";

const headers = { "Cache-Control": "no-store" };

async function jsonInput<T>(request: Request, schema: ZodType<T>) {
  const body = await request.json().catch((error) => {
    log("debug", "request.json_rejected", { error: errorDetails(error) });
    return undefined;
  });
  const result = schema.safeParse(body);
  if (!result.success) {
    log("debug", "request.validation_rejected", {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join("."), code: issue.code, message: issue.message,
      })),
    });
    throw new IdentityError(400, "invalid_input", "Invalid request body.");
  }
  log("debug", "request.input_validated");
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
        log("debug", "request.rejected", { reason: error.code, status: error.status });
        return Response.json({ error: { code: error.code, message: error.message } }, {
          status: error.status,
          headers: error.code === "unauthorized" ? { ...headers, "WWW-Authenticate": "Bearer" } : headers,
        });
      }
      log("error", "admin.unexpected_error", { category: errorCategory(error), error: errorDetails(error) });
      return json({
        error: { code: "internal_error", message: "Internal server error.", requestId: currentRequestId() },
      }, 500);
    }
  };
}

export function adminApi(identity: ReturnType<typeof createIdentity>) {
  const actor = (request: Request) => identity.authenticate(request.headers.get("authorization"));
  return {
    login: endpoint(async (request: Request) => {
      const { email, password } = await jsonInput(request, loginInput);
      return json(await withSensitiveValues([password], () => identity.login(email, password)));
    }),
    list: endpoint(async (request: Request) => json({ users: await identity.list(await actor(request)) })),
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
