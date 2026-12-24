// What the commands of one `pnpm verify` run share on disk: `private/` (secrets and browser profiles, deleted by
// stop) and `evidence/` (kept).
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type Account = { email: string; password: string; secret?: string; lastStep?: number };
export type State = {
  serverPid: number; origin: string; revision: string; databaseUrl: string; logFile: string; outbox: string;
  app: { home: string; redirect: string; logout: string; protected: string };
  accounts: Record<string, Account>;
  browsers: Record<string, { pid: number; endpoint: string }>;
};

export const runsDir = resolve(".verify");
export const runDir = (run: string) => join(runsDir, run);
export const privateDir = (run: string) => join(runDir(run), "private");
export const evidenceDir = (run: string) => join(runDir(run), "evidence");
const stateFile = (run: string) => join(privateDir(run), "state.json");

export const readState = (run: string): State | undefined =>
  existsSync(stateFile(run)) ? JSON.parse(readFileSync(stateFile(run), "utf8")) as State : undefined;

export function writeState(run: string, state: State) {
  const next = `${stateFile(run)}.next`;
  writeFileSync(next, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(next, stateFile(run));
}

export const launchedRuns = () => existsSync(runsDir) ? readdirSync(runsDir).filter((run) => existsSync(privateDir(run))) : [];

/** Only a process that still names this run's directory is ours: the system reuses process IDs. */
export function isOurs(pid: number, run: string) {
  try {
    return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(privateDir(run));
  } catch {
    return false;
  }
}

/** The source that a launched Porto was copied from. Edits after the launch do not reach it. */
export function sourceRevision() {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z", "--",
    "app", "src", "drizzle", "public", "next.config.ts", "postcss.config.mjs", "package.json", "pnpm-lock.yaml"], { encoding: "utf8" })
    .split("\0").filter((file) => file && existsSync(file)).sort();
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update("\0").update(readFileSync(file)).update("\0");
  return hash.digest("hex").slice(0, 12);
}

/** `@ana.email`, `@ana.password` and `@app.home` name what the run made up, so no secret is typed or printed. */
export function valueOf(state: State, text: string) {
  const [, name, field] = /^@(\w[\w-]*)\.(\w+)$/.exec(text) ?? [];
  if (!name) return text;
  if (name === "app") {
    if (!(field in state.app)) throw new Error(`Unknown value ${text}. Use ${Object.keys(state.app).map((key) => `@app.${key}`).join(", ")}.`);
    return state.app[field as keyof State["app"]];
  }
  if (field !== "email" && field !== "password") throw new Error(`Unknown value ${text}. Use @${name}.email or @${name}.password.`);
  state.accounts[name] ??= { email: `${name}@example.test`, password: randomBytes(18).toString("base64url") };
  return state.accounts[name][field];
}

export function redact(state: State | undefined, text: string) {
  let clean = text.replace(/((?:token|code|sig|state)=)[^&\s"']+/g, "$1[redacted]");
  for (const { password, secret } of Object.values(state?.accounts ?? {})) {
    for (const value of [password, secret]) if (value) clean = clean.replaceAll(value, "[redacted]");
  }
  return clean;
}
