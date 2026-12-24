import type { ZodType } from "zod";
import { IdentityError } from "./identity/service";
import { currentRequestId, errorCategory, errorDetails, log } from "./logging";

// Shared by the administrative REST APIs.
export const headers = { "Cache-Control": "no-store" };

export function invalidInput(message = "Invalid request body.") {
  return new IdentityError(400, "invalid_input", message);
}

export function parseInput<T>(value: unknown, schema: ZodType<T>, message?: string) {
  const result = schema.safeParse(value);
  if (!result.success) {
    log("debug", "request.validation_rejected", {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join("."), code: issue.code, message: issue.message,
      })),
    });
    throw invalidInput(message);
  }
  log("debug", "request.input_validated");
  return result.data;
}

export async function jsonInput<T>(request: Request, schema: ZodType<T>) {
  const body = await request.json().catch((error) => {
    log("debug", "request.json_rejected", { error: errorDetails(error) });
    return undefined;
  });
  return parseInput(body, schema);
}

export function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers });
}

export function noContent() {
  return new Response(null, { status: 204, headers });
}

export function endpoint<Args extends unknown[]>(run: (...args: Args) => Promise<Response>) {
  return async (...args: Args) => {
    try {
      return await run(...args);
    } catch (error) {
      if (error instanceof IdentityError) {
        log("debug", "request.rejected", { reason: error.code, status: error.status });
        return Response.json({ error: { code: error.code, message: error.message } }, {
          status: error.status,
          headers: { ...headers, ...error.headers, ...(error.code === "unauthorized" ? { "WWW-Authenticate": "Bearer" } : {}) },
        });
      }
      log("error", "admin.unexpected_error", { category: errorCategory(error), error: errorDetails(error) });
      return json({
        error: { code: "internal_error", message: "Internal server error.", requestId: currentRequestId() },
      }, 500);
    }
  };
}
