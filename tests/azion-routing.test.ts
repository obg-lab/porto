import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

type Rule = {
  active: boolean;
  criteria: { variable: string; conditional: string; operator: string; argument: string }[][];
  behaviors: { type: string }[];
};
const require = createRequire(import.meta.url);
const config = require("../azion.config.cjs") as { applications: { rules: { request: Rule[] } }[] };

test("Azion routes the dynamic JWKS to the function without changing static asset routing", () => {
  function matchedBehaviors(uri: string) {
    return config.applications[0].rules.request
      .filter((rule) => rule.active && rule.criteria.every((group) => group.every((criterion, index) => {
        assert.equal(criterion.variable, "${uri}");
        assert.equal(criterion.conditional, index === 0 ? "if" : "and");
        switch (criterion.operator) {
          case "matches": return new RegExp(criterion.argument).test(uri);
          case "is_not_equal": return uri !== criterion.argument;
          default: assert.fail(`Unsupported test criterion: ${criterion.operator}`);
        }
      })))
      .flatMap((rule) => rule.behaviors.map(({ type }) => type));
  }

  for (const uri of ["/oauth/jwks", "/oauth/jwks.json"]) {
    const jwks = matchedBehaviors(uri);
    assert.ok(jwks.includes("run_function"));
    assert.ok(!jwks.includes("set_connector"), "JWKS must not be served from storage");
    assert.ok(!jwks.includes("set_cache_policy"), "JWKS must not inherit the static cache policy");
  }
  assert.ok(matchedBehaviors("/sso/sun.svg").includes("set_connector"));
  assert.ok(matchedBehaviors("/assets/data.json").includes("set_connector"));
});
