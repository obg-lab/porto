import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

type Criterion = { variable: string; conditional: string; operator: string; argument: string };
type Behavior = { type: string; attributes?: Record<string, unknown> };
const require = createRequire(import.meta.url);
const config = require("../azion.config.cjs") as {
  firewall?: {
    name: string; active: boolean; networkProtection: boolean;
    rules: { name: string; active: boolean; criteria: Criterion[]; behaviors: Behavior[] }[];
  }[];
  applications: { rules: { request: { active: boolean; criteria: Criterion[][]; behaviors: Behavior[] }[] } }[];
  workloads: { domains?: string[]; deployments: { strategy: { attributes: { application: string; firewall?: string } } }[] }[];
};

function rateLimited(method: string, uri: string) {
  const values: Record<string, string> = { "${request_method}": method, "${request_uri}": uri };
  return (config.firewall ?? []).flatMap((firewall) => firewall.rules).some((rule) =>
    rule.active && rule.criteria.every(({ variable, conditional, operator, argument }, index) => {
      assert.equal(conditional, index === 0 ? "if" : "and");
      assert.ok(variable in values, `Unsupported test variable: ${variable}`);
      switch (operator) {
        case "is_equal": return values[variable] === argument;
        case "does_not_match": return !new RegExp(argument).test(values[variable]);
        default: assert.fail(`Unsupported test operator: ${operator}`);
      }
    }));
}

test("Azion rate limits every request that can submit credentials", () => {
  for (const uri of [
    "/api/admin/auth/login",
    "/api/admin/auth/login?next=1",
    "//api/admin/auth/login",
    "/api/admin/auth/%6Cogin",
    "/sso/sign-in",
    "/sso/sign-in?client_id=x&sig=y",
    "/sso/recovery",
    "/sso/recovery?client_id=x&sig=y",
    "/reset-password",
    "/invite",
    "/account",
    // Next.js forwards a Server Action posted to any other page, including a missing one.
    "/",
    "/missing",
    "/api/missing",
    // These start under /oauth/ but normalize to another route.
    "/oauth/../sso/sign-in",
    "/oauth/%2e%2e/sso/sign-in",
    "/oauth\\..\\sso/sign-in",
  ]) assert.ok(rateLimited("POST", uri), `POST ${uri} must be rate limited`);
});

test("Azion does not rate limit page views or server-to-server OAuth calls", () => {
  for (const uri of ["/", "/sso/sign-in?sig=y", "/oauth/oauth2/authorize"]) {
    assert.ok(!rateLimited("GET", uri), `GET ${uri} must not be rate limited`);
  }
  for (const uri of ["/oauth/oauth2/token", "/oauth/oauth2/end-session/confirm", "/oauth/sign-out"]) {
    assert.ok(!rateLimited("POST", uri), `POST ${uri} must not be rate limited`);
  }
});

test("Azion limits each client IP and attaches the firewall to the workload", () => {
  assert.equal(config.firewall?.length, 1);
  const [firewall] = config.firewall!;
  assert.equal(firewall.active, true);
  // Set Rate Limit is refused unless a firewall module is enabled.
  assert.equal(firewall.networkProtection, true);
  assert.deepEqual(firewall.rules.map(({ behaviors }) => behaviors), [[{
    type: "set_rate_limit",
    // Azion refuses a burst size on per-minute limits; the config schema takes a string.
    attributes: { type: "minute", limitBy: "client_ip", averageRateLimit: "20" },
  }]]);
  for (const deployment of config.workloads.flatMap(({ deployments }) => deployments)) {
    assert.equal(deployment.strategy.attributes.firewall, firewall.name);
  }
});

test("Azion redirects HTTP to HTTPS before any other request rule", () => {
  const [first] = config.applications[0].rules.request;
  assert.equal(first.active, true);
  assert.deepEqual(first.criteria, [[{ variable: "${uri}", conditional: "if", operator: "matches", argument: "^/" }]]);
  assert.deepEqual(first.behaviors, [{ type: "redirect_http_to_https" }]);
});

test("the preview address is declared, so a deploy keeps it", () => {
  assert.deepEqual(config.workloads.map(({ domains }) => domains), [["porto-preview.azion.app"]]);
});
