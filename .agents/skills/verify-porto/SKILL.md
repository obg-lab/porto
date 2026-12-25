---
name: verify-porto
description: Launch a disposable Porto and prove work in it as a person would, through the administration panel, the member pages, and a connected application, then run the Impeccable doctor and audit. Use before calling any Porto feature, fix, or refactor done, and whenever you need to see a screen, reproduce a bug, or collect evidence.
---

# Verify Porto

Porto's main surface is web: the panel at `/admin`, sign-in at `/sso`, the emailed link pages, and **Minha conta** at `/account`. `pnpm verify` starts a private copy of this checkout and drives it through Chromium, one command at a time. It needs `openssl` and Chromium (`pnpm exec playwright install chromium`). It uses no `.env`, real account, email provider, or remote database.

This does not replace automated tests. The REST API, the database, and concurrency are proved by `pnpm test` and `pnpm test:functional`; regressions in screens by `pnpm test:e2e`.

## The validation, in order

1. Run the automated checks for the change: `pnpm lint`, `pnpm typecheck`, `pnpm test`, and the functional or end-to-end files it affects.
2. [Launch](#launch) and run the [doctor](#doctor).
3. Drive every entry point of each affected feature in the [feature map](features/README.md), including one refusal or error.
4. Run the [Impeccable checks](#impeccable-checks).
5. Look at the screenshots, [clean up](#cleanup), and report what was proved, where the evidence is, and what was not checked.

If the change adds or alters user-visible behavior, update the feature map in the same change.

## Launch

```sh
pnpm verify launch
```

It takes about 10 seconds: it copies the working tree, applies every migration, creates an owner, and starts Porto and a sample application (`@app.home`). It prints the run ID only when Porto answers. Changes made to the code afterwards do not reach the copy; stop and launch again.

Runs are independent, each with its own ports, database, and browsers. With more than one, pass `--run <id>` to every command. Choose an ID with `launch --run <id>`. Send one command at a time to a run.

## Doctor

```sh
pnpm verify doctor
```

Read-only. It checks that the process belongs to this run, that Porto answers at its own address, that every migration is applied, that an owner exists, and that the copy matches the current code. If it fails, stop and launch again.

## Drive

`pnpm verify help` lists the commands. The usual ones:

```sh
pnpm verify sign-in /admin/members            # as the owner, setting up the second factor the first time
pnpm verify click link "Adicionar pessoa"     # by role and exact accessible name
pnpm verify fill E-mail @ana.email            # by label
pnpm verify choose "Adicionar ao grupo" Oficina
pnpm verify expect Pendente --in "row:ana@example.test"
pnpm verify open-mail @ana.email invitation --as ana
pnpm verify see                               # when you do not know what is on screen
```

- `--as <person>` picks whose browser to use. Each name has its own cookies; the default is `owner`.
- `@ana.email` and `@ana.password` stand for values that the run makes up for any name. They, and the links in messages, are never printed.
- Names match exactly. `--loose` accepts a part, and `--in "row:…"` or `--in "region:…"` looks only inside that element.
- Every command ends with the page and its heading. It exits with 1 when it fails. `PAGE ERROR` lines are React or runtime errors: treat them as failures.

## Evidence

Everything goes to `.verify/<run>/evidence/`, which Git ignores: `actions.log` has every command and result, and `shot <name>` keeps a screenshot with the page's roles and names.

- Use the screens a person uses. Do not write to the database or call domain functions to reach a state.
- Capture the action and its result: before, after, and what was refused.
- Confirm a change in a second place: the invitation in the outbox, the access inside the connected application, or the event in **Histórico**.
- `mail` proves that Porto wrote a message to the local outbox, not that a provider sends it.
- Open the screenshots before reporting. Take narrow screens too: `shot <name> --width 360`.
- Local evidence says nothing about Azion or remote Turso. Say so in the report.

## Impeccable checks

Both are part of every validation. From the repository root:

**Doctor**, always. It finds design documents that no longer match the code:

```sh
.agents/skills/impeccable/scripts/impeccable doctor --json
```

Compare with the findings that existed before the change. Follow the `impeccable` skill's `doctor` reference for what each severity asks. Never run `document`, `init`, or `design-compact --write` unattended.

**Audit**, for each screen that the change alters or whose data it changes. Load the `impeccable` skill with `audit <screen>` and follow its reference to the score and the P0–P3 findings. For its detector, scan both the source and the rendered page, which can be behind the sign-in:

```sh
.agents/skills/impeccable/scripts/impeccable detect app --json
pnpm verify open /admin/access
pnpm verify cdp                                # prints the port
.agents/skills/impeccable/scripts/impeccable detect --cdp <port> --target /admin/access --json
```

Exit code 2 means that there are findings, not that the scan failed. The detector is one input to the audit, not the audit. Fix P0 and P1 findings caused by the change before calling it done, and report the others. If the change affects no screen, write "audit: no screen affected" and why.

Known on 2026-12-25, before any later change: `doctor` reports `design-md-sprawl`, `hook-not-installed`, and `design-md-coverage`; the detector reports nothing for `app`.

The tool's browser uses the light setting. Look at a changed screen with the computer in dark mode too: Porto must look the same. The end-to-end accessibility checks run in both.

## Cleanup

```sh
pnpm verify stop
```

It stops only the processes of that run and deletes its database, secrets, and browser profiles. The evidence stays. Run it after a failed attempt too. Never stop Porto by process name: another run or the person's own server may be up.
