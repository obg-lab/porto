import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { log, traceAction, withSensitiveValues } from "../src/logging";

function capture(t: TestContext) {
  const lines: Record<string, unknown>[] = [];
  const keep = (line: unknown) => { lines.push(JSON.parse(String(line))); };
  for (const method of ["log", "warn", "error"] as const) t.mock.method(console, method, keep);
  return lines;
}

test("an action's lines share a request ID, and report its outcome without its values", async (t) => {
  const lines = capture(t);
  const secret = "typed-by-the-person";
  const result = await traceAction("accounts.reset_password", () => withSensitiveValues([secret], async () => {
    log("info", "test.work", { note: `tried ${secret}` });
    return { status: "invalid" as const, email: "someone@example.test" };
  }));
  assert.equal(result.status, "invalid");
  const work = lines.find((line) => line.event === "test.work")!;
  const done = lines.find((line) => line.event === "request.completed")!;
  assert.equal(work.note, "tried [redacted]");
  assert.deepEqual([done.operation, done.outcome, done.requestId], ["accounts.reset_password", "invalid", work.requestId]);
  assert.ok(!JSON.stringify(lines).includes(secret) && !JSON.stringify(lines).includes("someone@"));
});

test("an action that fails is logged by category only, and still throws", async (t) => {
  const lines = capture(t);
  const failure = Object.assign(new Error("Failed query: params: Ana Lima,hash-value"), { code: "SQLITE_BUSY" });
  await assert.rejects(traceAction("accounts.accept_invitation", async () => { throw failure; }), failure);
  const unexpected = lines.find((line) => line.event === "request.unexpected_error")!;
  assert.equal(unexpected.category, "SQLITE_BUSY");
  assert.equal(lines.find((line) => line.event === "request.completed")!.outcome, "error");
  assert.ok(!JSON.stringify(lines).includes("Ana Lima"));
});
