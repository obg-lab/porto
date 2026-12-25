import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { apiRoute, betterAuthLogger, errorCategory, log } from "../src/logging";

function environment(t: TestContext, name: string, value?: string) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

function logLevel(t: TestContext, level?: string) {
  environment(t, "PORTO_LOG_LEVEL", level);
}

test("API logs correlate concurrent requests and include redacted error diagnostics", async (t) => {
  const output = t.mock.method(console, "log", () => {});
  const errors = t.mock.method(console, "error", () => {});
  logLevel(t, "debug");
  const secret = "private-test-value";
  const databaseToken = "private-database-token";
  const authSecret = "private-auth-secret";
  environment(t, "PORTO_OWNER_PASSWORD", secret);
  environment(t, "PORTO_DATABASE_AUTH_TOKEN", databaseToken);
  environment(t, "PORTO_BETTER_AUTH_SECRET", authSecret);
  const path = "private-member-record";
  const request = new Request(`https://porto.example.test/api/admin/users/${path}?code=${path}`, {
    headers: { Authorization: `Bearer ${path}`, Cookie: `session=${path}`, "X-Request-Id": path },
  });
  const success = apiRoute("admin.users.read", async () => {
    await Promise.resolve();
    log("debug", "test.lookup");
    return Response.json({ private: path });
  });
  const failure = apiRoute("admin.users.delete", async () => {
    await Promise.resolve();
    const cause = Object.assign(new Error(`constraint failed for ${databaseToken} and ${authSecret}`), { code: "SQLITE_CONSTRAINT" });
    throw new Error(`database failed for ${secret}`, { cause });
  });
  const [ok, failed] = await Promise.all([success(request), failure(request)]);
  assert.equal(ok.status, 200);
  assert.equal(failed.status, 500);
  const okId = ok.headers.get("x-request-id");
  const failedId = failed.headers.get("x-request-id");
  assert.ok(okId && failedId && okId !== failedId);
  assert.equal((await failed.json() as { error: { requestId: string } }).error.requestId, failedId);
  const lines = [output, errors]
    .flatMap((sink) => sink.mock.calls)
    .map((call) => String(call.arguments[0]));
  assert.ok(lines.every((line) => [secret, databaseToken, authSecret, path].every((value) => !line.includes(value))));
  const events = lines.map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.requestId === okId && event.event === "test.lookup" && event.level === "debug"));
  assert.ok(events.some((event) => event.requestId === failedId && event.event === "request.completed" &&
    event.level === "error" && event.status === 500));
  assert.ok(events.some((event) => event.requestId === okId && event.event === "request.completed" &&
    event.level === "info" && event.status === 200 && typeof event.durationMs === "number"));
  const failureEvent = events.find((event) => event.requestId === failedId && event.event === "request.unexpected_error");
  assert.ok(failureEvent);
  assert.equal(failureEvent.category, "SQLITE_CONSTRAINT");
  assert.equal(failureEvent.error.name, "Error");
  assert.equal(failureEvent.error.message, "database failed for [redacted]");
  assert.match(failureEvent.error.stack, /\[redacted\]/);
  assert.equal(failureEvent.error.cause.code, "SQLITE_CONSTRAINT");
  assert.equal(failureEvent.error.cause.message, "constraint failed for [redacted] and [redacted]");
});

test("the default log level omits debug detail and cached discovery has no per-request header", async (t) => {
  const output = t.mock.method(console, "log", () => {});
  logLevel(t);
  const handler = apiRoute("oidc.discovery", async () => {
    log("debug", "test.detail");
    return Response.json({}, { headers: { "Cache-Control": "public, max-age=300" } });
  });
  const response = await handler(new Request("https://porto.example.test/.well-known/openid-configuration"));
  assert.equal(response.headers.get("x-request-id"), null);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  assert.deepEqual(output.mock.calls.map((entry) => JSON.parse(String(entry.arguments[0])).event), ["request.completed"]);
});

test("dependency diagnostics keep the message and errors but not user data", (t) => {
  const errors = t.mock.method(console, "error", () => {});
  logLevel(t, "error");
  betterAuthLogger.log(
    "error",
    "fallback join failed for ada@example.test",
    { where: { email: "ada@example.test" } },
    new Error("query failed"),
  );
  const event = JSON.parse(String(errors.mock.calls[0]?.arguments[0]));
  assert.equal(event.message, "fallback join failed for [email]");
  assert.equal(event.error.name, "Error");
  assert.equal(event.error.message, "query failed");
  assert.deepEqual(event.argumentTypes, ["object", "error"]);
  assert.equal(JSON.stringify(event).includes("ada@example.test"), false);
  assert.equal(JSON.stringify(event).includes("\"where\""), false);
});

test("database error codes are categorized instead of being reported as unexpected", () => {
  const error = new Error("input error", {
    cause: Object.assign(new Error("SQL input error"), { code: "SQL_INPUT_ERROR" }),
  });
  assert.equal(errorCategory(error), "SQL_INPUT_ERROR");
  assert.equal(errorCategory(new TypeError("unknown")), "unexpected");
});

test("the token of an emailed link and the email API key are redacted anywhere in a log entry", (t) => {
  const output = t.mock.method(console, "log", () => {});
  logLevel(t, "info");
  environment(t, "PORTO_EMAIL_API_KEY", "private-email-key");
  log("info", "example", {
    path: "/invite?token=private-link-token", url: "https://porto.example.test/recover?a=1&token=private-link-token#x",
    note: "key private-email-key",
  });
  const text = String(output.mock.calls[0].arguments[0]);
  assert.doesNotMatch(text, /private-/);
  assert.match(text, /\/invite\?token=\[redacted\]/);
});
