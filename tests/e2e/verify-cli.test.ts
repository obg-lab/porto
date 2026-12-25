// The tool behind the verify-porto skill, run as an agent runs it: one process per command.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

const run = `test-${process.pid}`;
const dir = join(".verify", run);

function verify(...args: string[]) {
  return new Promise<{ code: number; output: string }>((done) => {
    execFile(process.execPath, ["--import", "tsx", "tests/verify/cli.ts", ...args, "--run", run], { timeout: 240_000 },
      (error, stdout, stderr) => done({ code: error ? Number(error.code ?? 1) : 0, output: stdout + stderr }));
  });
}
async function succeeds(...args: string[]) {
  const { code, output } = await verify(...args);
  assert.equal(code, 0, `${args.join(" ")}: ${output}`);
  return output;
}

after(async () => {
  await verify("stop");
  rmSync(dir, { recursive: true, force: true });
});

test("launches Porto, drives it across commands, and keeps the evidence after stopping", { timeout: 600_000 }, async () => {
  assert.equal((await verify("doctor")).code, 1, "nothing runs yet");
  mkdirSync(join(dir, "private"), { recursive: true }); // What an interrupted launch leaves.
  await succeeds("stop");
  await succeeds("launch");
  assert.match(await succeeds("doctor"), /ready to drive/);
  assert.equal((await verify("launch")).code, 1, "a run is never launched twice");

  const secrets = JSON.parse(readFileSync(join(dir, "private/state.json"), "utf8")) as { accounts: Record<string, { password: string }> };
  let output = await succeeds("sign-in", "/admin/members/new");
  output += await succeeds("fill", "E-mail", "@ana.email");
  output += await succeeds("click", "button", "Enviar convite");
  output += await succeeds("expect", "Convite enviado.");
  output += await succeeds("mail", "@ana.email");
  output += await succeeds("open-mail", "@ana.email", "invitation", "--as", "ana");
  output += await succeeds("shot", "invited", "--as", "ana");
  assert.match(output, /invitation/);
  assert.match(output, /\/invite/);
  assert.doesNotMatch(output, /token=[0-9a-f]/, "a live link is never printed");
  assert.ok(!output.includes(secrets.accounts.owner.password), "a password is never printed");

  await succeeds("open", "/admin");
  assert.match(await succeeds("click", "button", "Sair"), /\/sso\/sign-in/, "nothing covers the sidebar");
  const missing = await verify("expect", "Este texto não existe", "--wait", "1");
  assert.equal(missing.code, 1, "a missing state fails");

  await succeeds("stop");
  assert.ok(!existsSync(join(dir, "private")), "secrets and browser profiles are gone");
  const evidence = readdirSync(join(dir, "evidence"));
  for (const name of ["invited.png", "invited.aria.txt", "actions.log"]) assert.ok(evidence.includes(name), name);
  const log = readFileSync(join(dir, "evidence/actions.log"), "utf8");
  assert.match(log, /click button Enviar convite/);
  assert.doesNotMatch(log, /token=[0-9a-f]/);
  assert.equal((await verify("doctor")).code, 1, "stopped");
});
