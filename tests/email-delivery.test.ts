// The provider contract against a local HTTP server. Nothing here reaches Resend.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { sendEmail, type Email } from "../src/email";

const env = {
  PORTO_BETTER_AUTH_URL: "https://porto.example.test",
  PORTO_EMAIL_PROVIDER: "resend",
  PORTO_EMAIL_API_KEY: "test-api-key-private",
  PORTO_EMAIL_FROM: "Porto <porto@example.test>",
};
const secretPath = "/recover?token=private-link-token";
const email: Email = {
  to: "ana.private@example.test",
  message: { kind: "password_recovery", path: secretPath },
  idempotencyKey: "password_recovery/delivery-1",
};

type Received = { method?: string; url?: string; headers: IncomingHttpHeaders; body: string };

async function provider(t: TestContext, answer: (response: ServerResponse) => void) {
  const requests: Received[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      requests.push({ method: request.method, url: request.url, headers: request.headers, body });
      answer(response);
    });
  });
  // Never keeps the process alive: a failed assertion can skip the cleanup below.
  server.on("connection", (socket) => socket.unref());
  server.listen(0, "127.0.0.1").unref();
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { requests, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/emails` };
}

const reply = (status: number, headers: Record<string, string> = {}) => (response: ServerResponse) => {
  // A provider error may quote what it was sent; none of it may be logged.
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify({ id: "id-1", message: `${email.to} ${secretPath} ${env.PORTO_EMAIL_API_KEY}` }));
};

/** Captures every log line, so each test proves that nothing private is written. */
function capture(t: TestContext) {
  const lines: string[] = [];
  for (const method of ["debug", "log", "info", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  }
  const previous = process.env.PORTO_LOG_LEVEL;
  process.env.PORTO_LOG_LEVEL = "debug";
  t.after(() => {
    if (previous === undefined) delete process.env.PORTO_LOG_LEVEL;
    else process.env.PORTO_LOG_LEVEL = previous;
    const output = lines.join("\n");
    for (const secret of ["ana.private", "private-link-token", "/recover", "porto.example", env.PORTO_EMAIL_API_KEY]) {
      assert.equal(output.includes(secret), false, "a private value reached the log");
    }
  });
  return lines;
}

test("sends one authenticated request with the idempotency key", async (t) => {
  capture(t);
  const { requests, endpoint } = await provider(t, reply(200));
  assert.deepEqual(await sendEmail(email, { env, endpoint }), { status: "sent" });
  assert.equal(requests.length, 1);
  const [{ method, url, headers, body }] = requests;
  assert.equal(method, "POST");
  assert.equal(url, "/emails");
  assert.equal(headers.authorization, `Bearer ${env.PORTO_EMAIL_API_KEY}`);
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["idempotency-key"], email.idempotencyKey);
  const sent = JSON.parse(body);
  assert.deepEqual(Object.keys(sent).sort(), ["from", "html", "subject", "text", "to"]);
  assert.equal(sent.from, env.PORTO_EMAIL_FROM);
  assert.deepEqual(sent.to, [email.to]);
  assert.equal(sent.subject, "Redefinição de senha em Porto");
  assert.ok(sent.text.includes(`https://porto.example.test${secretPath}`));
  assert.ok(sent.html.includes(`https://porto.example.test${secretPath}`));
});

test("uses Resend's endpoint and leaves redirects alone by default", async (t) => {
  capture(t);
  const calls: Array<[string, RequestInit]> = [];
  const result = await sendEmail(email, {
    env,
    fetch: async (url, init) => { calls.push([String(url), init!]); return Response.json({ id: "id-1" }); },
  });
  assert.equal(result.status, "sent");
  assert.equal(calls[0][0], "https://api.resend.com/emails");
  assert.equal(calls[0][1].redirect, "manual");
  // Resend answers 403 to a request without one, and not every runtime adds it.
  assert.equal(new Headers(calls[0][1].headers).get("user-agent"), "porto");
});

test("an error answer becomes a safe category, after one attempt", async (t) => {
  const lines = capture(t);
  for (const [status, category] of [
    [400, "rejected"], [401, "unauthorized"], [403, "unauthorized"], [409, "rejected"], [422, "rejected"],
    [429, "rate_limited"], [500, "provider_error"], [503, "provider_error"], [302, "provider_error"],
  ] as const) {
    const { requests, endpoint } = await provider(t, reply(status, { location: "http://127.0.0.1:9/" }));
    assert.deepEqual(await sendEmail(email, { env, endpoint }), { status: "failed", category }, String(status));
    assert.equal(requests.length, 1, String(status));
  }
  const warning = JSON.parse(lines.at(-1)!);
  assert.equal(warning.event, "email.send_failed");
  assert.equal(warning.kind, "password_recovery");
  assert.equal(warning.category, "provider_error");
  assert.equal(warning.status, 302);
});

test("a provider that does not answer in time", async (t) => {
  capture(t);
  const { endpoint } = await provider(t, () => {});
  const started = performance.now();
  assert.deepEqual(await sendEmail(email, { env, endpoint, timeoutMs: 200 }), { status: "failed", category: "timeout" });
  assert.ok(performance.now() - started < 2000);
});

test("the limit is 10 seconds unless a test shortens it", async (t) => {
  capture(t);
  const limit = t.mock.method(AbortSignal, "timeout");
  await sendEmail(email, { env, fetch: async () => new Response() });
  assert.deepEqual(limit.mock.calls[0].arguments, [10_000]);
});

test("a provider that cannot be reached", async (t) => {
  capture(t);
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  assert.deepEqual(await sendEmail(email, { env, endpoint: `http://127.0.0.1:${port}/emails` }),
    { status: "failed", category: "unreachable" });
});

test("an error that quotes the request is not logged and does not escape", async (t) => {
  capture(t);
  const result = await sendEmail(email, {
    env,
    fetch: async () => { throw new Error(`failed ${email.to} ${secretPath} ${env.PORTO_EMAIL_API_KEY}`); },
  });
  assert.deepEqual(result, { status: "failed", category: "unreachable" });
});

test("email that is not configured sends nothing", async (t) => {
  const lines = capture(t);
  const fetch = t.mock.fn(globalThis.fetch);
  assert.deepEqual(await sendEmail(email, { env: {}, fetch }), { status: "not_configured" });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(JSON.parse(lines[0]).variable, "PORTO_EMAIL_PROVIDER");
});

test("a message that cannot be sent safely is refused before any request", async (t) => {
  capture(t);
  const fetch = t.mock.fn(globalThis.fetch);
  for (const change of [
    { to: "a@example.test, b@example.test" }, { to: "Ana <ana.private@example.test>" }, { to: "" },
    { idempotencyKey: "" }, { idempotencyKey: "a".repeat(257) }, { idempotencyKey: "a\nb" },
    { message: { kind: "invitation" as const, path: "//evil.example.test/private-link-token" } },
  ]) {
    assert.deepEqual(await sendEmail({ ...email, ...change }, { env, fetch }),
      { status: "failed", category: "invalid_message" });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

async function temporary(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "porto-email-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const outbox = { PORTO_BETTER_AUTH_URL: "https://porto.example.test", PORTO_EMAIL_PROVIDER: "outbox", NODE_ENV: "test" };

test("the outbox writes one private file per message into a folder Git ignores", async (t) => {
  capture(t);
  const dir = join(await temporary(t), "outbox");
  const fetch = t.mock.fn(globalThis.fetch);
  const options = { env: outbox, outboxDir: dir, fetch };
  assert.deepEqual(await sendEmail(email, options), { status: "sent" });
  assert.deepEqual(await sendEmail(email, options), { status: "sent" });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), "*\n");
  const files = (await readdir(dir)).filter((file) => file.endsWith(".json"));
  assert.equal(files.length, 2);
  const written = JSON.parse(await readFile(join(dir, files[0]), "utf8"));
  assert.equal(written.to, email.to);
  assert.equal(written.kind, "password_recovery");
  assert.ok(written.text.includes(`https://porto.example.test${secretPath}`));
  assert.ok(written.html.includes("<a href="));
  assert.equal((await stat(join(dir, files[0]))).mode & 0o777, 0o600);
});

test("an outbox that cannot be written reports a failure without the path or message", async (t) => {
  capture(t);
  const dir = join(await temporary(t), "file");
  await (await import("node:fs/promises")).writeFile(dir, "");
  assert.deepEqual(await sendEmail(email, { env: outbox, outboxDir: dir }), { status: "failed", category: "outbox_error" });
});

test("production never writes an outbox", async (t) => {
  capture(t);
  const dir = join(await temporary(t), "outbox");
  assert.deepEqual(await sendEmail(email, { env: { ...outbox, NODE_ENV: "production" }, outboxDir: dir }),
    { status: "not_configured" });
  await assert.rejects(stat(dir), { code: "ENOENT" });
});
