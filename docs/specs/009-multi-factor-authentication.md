# Spec 009 — Multi-factor authentication

**Status:** Done; closed on 2026-12-25. Approved on 2026-12-23. Implemented and accepted on localhost on 2026-12-24, with integration tests, functional tests over HTTP, and end-to-end tests in Chromium. Setup, sign-in with a code and with a recovery code, and new recovery codes were also checked on `azion dev` with a local `sqld`. Not verified on Azion with remote Turso ([#4](https://github.com/obg-lab/porto/issues/4)), or with a physical phone, a screen reader, or other browsers ([#6](https://github.com/obg-lab/porto/issues/6)). Members turn it on and off in **Minha conta** ([Spec 005](005-member-accounts.md)).

A stolen password must not be enough to administer a community. Administrators must use a second factor; members can choose to.

## Scope

- Codes from an authenticator app (TOTP) and single-use recovery codes.
- Setup, sign-in, replacement, removal, and reset by an administrator or operator.
- The browser sign-in and the administrative API sign-in.

Out of scope: passkeys, SMS or email codes, remembered devices, a policy requiring MFA for all members, and API keys for automation.

## Who needs it

| Account | Rule |
| --- | --- |
| `owner`, `community_admin` | Required for the panel and the administrative API. |
| `member` | Optional. Available in **Minha conta** ([Spec 005](005-member-accounts.md)). |
| Any account that has set it up | Required on every new Porto sign-in, including one started by a connected application. |

An administrator who has not set it up can still sign in to connected applications, because that is member access. That session cannot open the panel. A member promoted to administrator must set it up before their first administrative operation.

## Second factor rules

- **TOTP:** six digits, 30 seconds, SHA-1, as common authenticator apps expect. Accept one step before or after the current time. Reject a code already used by that account.
- **Recovery codes:** ten random codes, shown once, each usable once. Creating a new set cancels the old one.
- **Storage:** encrypt the TOTP secret and hash the recovery codes. A database copy alone must not reveal either.
- **Attempts:** a sign-in allows 5 wrong codes within 10 minutes, then requires the password again. After 10 wrong codes in 15 minutes, block second-factor attempts for that account for 15 minutes. Count in the database, because instances do not share memory.

**Decision:** Porto uses its own module, `src/mfa`, instead of Better Auth's two-factor plugin. The plugin accepts a reused code, keeps recovery codes recoverable, counts only consecutive failures, creates a session before the second factor, and can be turned off with the password alone. The module uses Web Crypto because Azion supports only part of `node:crypto`.

How the rules apply:

- The limit of 5 applies to one browser sign-in. The administrative API and changes to the second factor use the account limit of 10.
- A reused code counts as wrong. So does a wrong password given to change the second factor, so a stolen session cannot be used to guess it. While the account is blocked, the answer does not say whether the password was right.
- The tenth wrong attempt still answers that the code is wrong; later ones answer that the account is blocked.
- Setup and changes need a sign-in less than 12 hours old. Setting up a second factor marks only that browser session as verified.
- Replacing the second factor keeps other sessions and administrative tokens. A reset ends them.
- Changing `PORTO_BETTER_AUTH_SECRET` makes every second factor unusable.

## Browser flow

1. **Setup:** after the password, an administrator who opens the panel without a second factor goes to setup. Show a QR code and the same secret as text. Activate only after a correct code, then show the recovery codes and ask for confirmation that they were saved.
2. **Sign-in:** after a correct password, ask for the code and offer "Usar código de recuperação". Create no Porto session until the second factor succeeds.
3. **Return:** keep the validated authorization request through every step, so that a sign-in started in an application finishes there.
4. **Replace, create new codes, or remove:** require the password and a current code or recovery code. An administrator can replace the second factor but not remove it.

Record on the session when the second factor was completed. The panel checks this and the current role on every request.

## Administrative API

`POST /api/admin/auth/login` accepts one optional field: `totp` or `recoveryCode`.

| Situation | Response |
| --- | --- |
| Wrong email or password | `401 invalid_credentials`, as today |
| Correct password, no code | `401 mfa_required` |
| Wrong, expired, or reused code | `401 invalid_mfa_code` |
| Too many attempts | `429 mfa_locked` with `Retry-After` |
| Administrator without a second factor | `403 mfa_setup_required`. Setup happens in the browser. |
| Correct password and code | `200`, as today |

`mfa_required` confirms that the password was correct. This is unavoidable in a two-step sign-in and is limited by the attempt rules and the ingress rate limit.

The access token records that MFA was used. Protected endpoints reject tokens without it. `GET /api/admin/users` and `GET /api/admin/users/{id}` add `mfaEnabled`.

This is a breaking change for scripts that sign in with only a password. Update the Bruno collection, [`scripts/verify-deployment.mjs`](../../scripts/verify-deployment.mjs), and the README in the same change.

## Reset

`DELETE /api/admin/users/{id}/mfa` returns `204` and removes the second factor, ends the account's browser sessions, notifies connected clients, and rejects its older administrative tokens.

- An `owner` can reset any other account. A `community_admin` can reset only `member` accounts; resetting another administrator, combined with an email change, would allow taking over a peer.
- No one can reset their own through this endpoint.
- For an account without a second factor it returns `204` and only cancels a setup in progress.
- If the only owner loses the device and the recovery codes, the operator runs `pnpm owner:reset-mfa --email <address>` with database access. It accepts only owner accounts and records the event.

A password reset never removes the second factor.

## Rollout

Setup needs a browser sign-in that no application started. Deliver the direct sign-in mode from [Spec 008](008-admin-panel.md#browser-access) with this spec, before the rest of the panel.

1. Release setup and sign-in checks for accounts that opt in.
2. The owner sets up MFA and stores the recovery codes.
3. Release enforcement for administrators. Until each one completes setup, they are sent to it on their next panel visit.

Do not add a setting that turns enforcement off.

## History

Record `mfa_enabled`, `mfa_replaced`, `mfa_disabled`, `mfa_reset`, `mfa_recovery_code_used`, `mfa_recovery_codes_created`, `mfa_failed`, and `mfa_locked`. Never record a code or secret.

## Acceptance criteria

1. An administrator without MFA is sent to setup and cannot open the panel or use the API before completing it.
2. A correct password alone creates no session or administrative token for an account with MFA.
3. A TOTP code and a recovery code each work once, including under simultaneous attempts.
4. Attempt limits hold across two application instances.
5. A sign-in started in a connected application completes the second factor and returns there.
6. A `community_admin` cannot reset another administrator. The operator command recovers a sole owner.
7. A password reset does not bypass the second factor.

## Tests

- **Unit:** TOTP against published test vectors, the time window, reuse, and recovery-code rules.
- **Integration:** every API response above, concurrent use, shared limits, reset effects, and role rules.
- **End to end:** setup followed by sign-in to the panel, and a sign-in started by an application.
- **Target runtime:** confirm on `azion dev` that the cryptography works, since Azion supports only part of `node:crypto`.
