import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

type Level = "debug" | "info" | "warn" | "error";
type Fields = Record<string, unknown>;
type Store = { operation: string; requestId: string; method?: string; sensitive: string[] };
const levels: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const context = new AsyncLocalStorage<Store>();
const secretVariables = ["PORTO_BETTER_AUTH_SECRET", "PORTO_DATABASE_AUTH_TOKEN", "PORTO_OWNER_PASSWORD", "PORTO_EMAIL_API_KEY"] as const;
const maxDepth = 5;
const maxString = 16_384;
const sensitiveKey = /(?:password|passwd|secret|token|authorization|cookie|credentials?|hash|digest)$/i;
const emailPattern = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g;
// The single-use links of Spec 005.
const linkTokenPattern = /([?&]token=)[^&#\s"'<>]+/gi;
const bearerPattern = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;

function environmentSecrets() {
  return secretVariables.flatMap((name) => {
    const value = process.env[name];
    return value && value.length >= 8 ? [value] : [];
  });
}

function allSecrets() {
  return [...(context.getStore()?.sensitive ?? []), ...environmentSecrets()];
}

function redactString(value: string, secrets: string[]) {
  let result = value;
  for (const secret of secrets) result = result.split(secret).join("[redacted]");
  result = result.replace(emailPattern, "[email]").replace(bearerPattern, "Bearer [redacted]")
    .replace(linkTokenPattern, "$1[redacted]");
  return result.length > maxString ? `${result.slice(0, maxString)}…[truncated]` : result;
}

function serializeValue(value: unknown, secrets: string[], seen: Set<object>, depth: number): unknown {
  if (depth > maxDepth) return "[depth limit]";
  if (typeof value === "string") return redactString(value, secrets);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return String(value);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (value instanceof Error) {
    const record: Record<string, unknown> = {
      name: value.name,
      message: redactString(value.message, secrets),
    };
    if (value.stack) record.stack = redactString(value.stack, secrets);
    const included = new Set(["name", "message", "stack", "cause", "params", "body", "headers", "request", "response"]);
    for (const key of ["code", "errno", "syscall", "address", "port", "path", "status", "rawCode", "query"] as const) {
      const field = (value as Error & Record<string, unknown>)[key];
      if (field !== undefined) {
        record[key] = serializeValue(field, secrets, seen, depth + 1);
        included.add(key);
      }
    }
    if (value.cause !== undefined) record.cause = serializeValue(value.cause, secrets, seen, depth + 1);
    for (const [key, field] of Object.entries(value)) {
      if (included.has(key)) continue;
      record[key] = sensitiveKey.test(key) ? "[redacted]" : serializeValue(field, secrets, seen, depth + 1);
    }
    return record;
  }

  if (Array.isArray(value)) {
    return value.slice(0, 100).map((entry) => serializeValue(entry, secrets, seen, depth + 1));
  }

  const record: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value).slice(0, 100)) {
    record[key] = sensitiveKey.test(key) ? "[redacted]" : serializeValue(field, secrets, seen, depth + 1);
  }
  return record;
}

export function errorDetails(error: unknown) {
  return serializeValue(error, allSecrets(), new Set(), 0);
}

export function currentRequestId() {
  return context.getStore()?.requestId;
}

export function log(level: Level, event: string, fields: Fields = {}) {
  const configured = process.env.PORTO_LOG_LEVEL?.trim().toLowerCase();
  const minimum = configured === "debug" || configured === "warn" || configured === "error" ? levels[configured] : levels.info;
  if (levels[level] < minimum) return;
  const store = context.getStore();
  const entry = {
    timestamp: new Date().toISOString(),
    ...(serializeValue(fields, allSecrets(), new Set(), 0) as Fields),
    ...(store ? { operation: store.operation, method: store.method, requestId: store.requestId } : {}),
    level,
    event,
  };
  let line: string;
  try {
    line = JSON.stringify(entry);
  } catch {
    line = JSON.stringify({ timestamp: new Date().toISOString(), level, event, serialization: "failed" });
  }
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

const knownErrorCodes = new Set([
  "SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_CONSTRAINT", "SQLITE_CONSTRAINT_UNIQUE",
  "SQLITE_CONSTRAINT_FOREIGNKEY", "SQLITE_ERROR", "SQLITE_READONLY", "SQLITE_CANTOPEN",
  "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT",
]);

export function errorCategory(error: unknown) {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth++) {
    if (current === null || typeof current !== "object") break;
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && (/^[A-Z][A-Z0-9_]{2,63}$/.test(code) || knownErrorCodes.has(code))) return code;
    const name = (current as { name?: unknown }).name;
    if (name === "TimeoutError" || name === "AbortError") return name;
    current = (current as { cause?: unknown }).cause;
  }
  return "unexpected";
}

export function withSensitiveValues<T>(values: Array<string | undefined>, run: () => Promise<T>) {
  const store = context.getStore();
  if (!store) return run();
  const sensitive = values.filter((value): value is string => typeof value === "string" && value.length >= 8);
  if (!sensitive.length) return run();
  return context.run({ ...store, sensitive: [...store.sensitive, ...sensitive] }, run);
}

function trace<T>(operation: string, method: string, run: (requestId: string, elapsed: () => number) => Promise<T>) {
  const requestId = randomUUID();
  return context.run({ operation, method, requestId, sensitive: [] }, async () => {
    const started = performance.now();
    log("debug", "request.started");
    return run(requestId, () => Math.round(performance.now() - started));
  });
}

export function traceSignIn(run: () => Promise<Response | undefined>) {
  return trace("sso.sign_in", "POST", async (_, elapsed) => {
    try {
      const result = await run();
      const status = result?.status ?? 400;
      log(status >= 500 ? "error" : "info", "request.completed", { status, durationMs: elapsed() });
      return result;
    } catch (error) {
      log("error", "request.unexpected_error", { category: errorCategory(error), error: errorDetails(error) });
      log("error", "request.completed", { status: 500, durationMs: elapsed() });
      throw error;
    }
  });
}

/**
 * For a Server Action that answers with a status: correlates its lines, gives `withSensitiveValues` a request to
 * work in, and records the outcome. A failure is logged by category only, because a database error's message
 * carries the query's values. Redirect outside it: Next does that by throwing.
 */
export function traceAction<T extends { status: string }>(operation: string, run: () => Promise<T>) {
  return trace(operation, "POST", async (_, elapsed) => {
    try {
      const result = await run();
      log("info", "request.completed", { outcome: result.status, durationMs: elapsed() });
      return result;
    } catch (error) {
      log("error", "request.unexpected_error", { category: errorCategory(error) });
      log("error", "request.completed", { outcome: "error", durationMs: elapsed() });
      throw error;
    }
  });
}

export function apiRoute<Args extends unknown[]>(
  operationName: string | ((request: Request) => string),
  handler: (request: Request, ...args: Args) => Promise<Response>,
) {
  return (request: Request, ...args: Args) => {
    const operation = typeof operationName === "string" ? operationName : operationName(request);
    return trace(operation, request.method, async (requestId, elapsed) => {
      const admin = operation.startsWith("admin.");
      let response: Response;
      try {
        response = await handler(request, ...args);
      } catch (error) {
        log("error", "request.unexpected_error", { category: errorCategory(error), error: errorDetails(error) });
        response = Response.json(admin
          ? { error: { code: "internal_error", message: "Internal server error.", requestId } }
          : { error: "server_error" }, { status: 500, headers: { "Cache-Control": "no-store" } });
      }
      log(response.status >= 500 ? "error" : "info", "request.completed", {
        status: response.status, durationMs: elapsed(),
      });
      if (admin) response.headers.set("X-Request-Id", requestId);
      return response;
    });
  };
}

export const drizzleLogger = {
  logQuery(query: string) {
    const verb = /^\s*(select|insert|update|delete|begin|commit|rollback|create|alter|drop|pragma)\b/i.exec(query)?.[1];
    log("debug", "database.query", { statement: verb?.toLowerCase() ?? "other", query });
  },
};

// Better Auth can pass query values and user records as arguments. Keep the
// message and error details, but never serialize those arguments.
export const betterAuthLogger = {
  level: "debug" as const,
  log(level: Level, message: string, ...args: unknown[]) {
    const errors = args.filter((argument): argument is Error => argument instanceof Error);
    const argumentTypes = args.map((argument) => {
      if (argument instanceof Error) return "error";
      if (Array.isArray(argument)) return "array";
      return typeof argument;
    });
    log(level, "auth.provider_diagnostic", {
      message,
      argumentTypes,
      ...(errors.length === 1 ? { error: errorDetails(errors[0]) } : {}),
      ...(errors.length > 1 ? { errors: errors.map(errorDetails) } : {}),
    });
  },
};
