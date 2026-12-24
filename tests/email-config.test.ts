import assert from "node:assert/strict";
import { test } from "node:test";
import { emailConfig } from "../src/email/config";

const site = { PORTO_BETTER_AUTH_URL: "https://porto.example.test" };
const resend = {
  ...site,
  PORTO_EMAIL_PROVIDER: "resend",
  PORTO_EMAIL_API_KEY: "test-api-key",
  PORTO_EMAIL_FROM: "Comunidade <porto@example.test>",
};

test("reads the Resend configuration", () => {
  assert.deepEqual(emailConfig({ ...resend, PORTO_COMMUNITY_NAME: " Casa do Código Aberto " }), {
    provider: "resend",
    apiKey: "test-api-key",
    from: "Comunidade <porto@example.test>",
    origin: "https://porto.example.test",
    community: "Casa do Código Aberto",
  });
  assert.equal(emailConfig({ ...resend, PORTO_EMAIL_FROM: "porto@example.test" }).provider, "resend");
});

test("the community name falls back to Porto", () => {
  for (const PORTO_COMMUNITY_NAME of [undefined, "  "]) {
    const config = emailConfig({ ...resend, PORTO_COMMUNITY_NAME });
    assert.equal(config.provider === "resend" && config.community, "Porto");
  }
});

test("missing or invalid values name the variable and never throw or echo the value", () => {
  const cases: Array<[Record<string, string | undefined>, string]> = [
    [{}, "PORTO_EMAIL_PROVIDER"],
    [{ ...resend, PORTO_EMAIL_PROVIDER: "smtp-secret" }, "PORTO_EMAIL_PROVIDER"],
    [{ ...resend, PORTO_EMAIL_API_KEY: undefined }, "PORTO_EMAIL_API_KEY"],
    [{ ...resend, PORTO_EMAIL_API_KEY: "secret\nvalue" }, "PORTO_EMAIL_API_KEY"],
    [{ ...resend, PORTO_EMAIL_FROM: undefined }, "PORTO_EMAIL_FROM"],
    [{ ...resend, PORTO_EMAIL_FROM: "not-an-address" }, "PORTO_EMAIL_FROM"],
    [{ ...resend, PORTO_EMAIL_FROM: "a@example.test\r\nBcc: b@example.test" }, "PORTO_EMAIL_FROM"],
    [{ ...resend, PORTO_BETTER_AUTH_URL: undefined }, "PORTO_BETTER_AUTH_URL"],
    [{ ...resend, PORTO_BETTER_AUTH_URL: "https://porto.example.test/path" }, "PORTO_BETTER_AUTH_URL"],
    [{ ...resend, PORTO_BETTER_AUTH_URL: "ftp://porto.example.test" }, "PORTO_BETTER_AUTH_URL"],
  ];
  for (const [env, variable] of cases) {
    assert.deepEqual(emailConfig(env), { provider: undefined, variable });
  }
});

test("the outbox needs no key or sender, but only runs in development and test", () => {
  const outbox = { ...site, PORTO_EMAIL_PROVIDER: "outbox" };
  for (const NODE_ENV of ["development", "test"]) {
    assert.equal(emailConfig({ ...outbox, NODE_ENV }).provider, "outbox");
  }
  for (const NODE_ENV of ["production", "Production", "staging", "", undefined]) {
    assert.deepEqual(emailConfig({ ...outbox, NODE_ENV }), { provider: undefined, variable: "PORTO_EMAIL_PROVIDER" });
  }
});

test("a production build refuses the outbox even when handed a development environment", (t) => {
  const previous = process.env.NODE_ENV;
  Object.assign(process.env, { NODE_ENV: "production" });
  t.after(() => {
    if (previous === undefined) delete (process.env as Record<string, string>).NODE_ENV;
    else Object.assign(process.env, { NODE_ENV: previous });
  });
  assert.equal(emailConfig({ ...site, PORTO_EMAIL_PROVIDER: "outbox", NODE_ENV: "development" }).provider, undefined);
});

test("an address that is not a URL is reported, not thrown", () => {
  for (const PORTO_BETTER_AUTH_URL of ["abc", "http://", "porto.example.test"]) {
    assert.deepEqual(emailConfig({ PORTO_EMAIL_PROVIDER: "outbox", NODE_ENV: "test", PORTO_BETTER_AUTH_URL }),
      { provider: undefined, variable: "PORTO_BETTER_AUTH_URL" });
  }
});
