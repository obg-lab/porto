# Spec 005 — Member accounts

**Status:** Done; closed on 2026-12-25. Approved on 2026-12-23. Implemented and accepted on localhost on 2026-12-24, with integration tests, functional tests over HTTP, and end-to-end tests in Chromium that read the links from the local outbox. The link pages, recovery, password change, and **Minha conta** were also checked on `azion dev` with a local `sqld`. No real email was sent ([#5](https://github.com/obg-lab/porto/issues/5)). It was not verified on Azion with remote Turso ([#4](https://github.com/obg-lab/porto/issues/4)), or with a screen reader, a physical phone, or other browsers ([#6](https://github.com/obg-lab/porto/issues/6)). The registration frame in Figma was not inspected. Depends on [ADR 002](../adr/002-transactional-email.md).

A person joins by invitation, chooses their own password, and can recover the account without help from an administrator.

## Scope

- Invitations: send, resend, cancel, expire, and accept.
- Email verification, password recovery, and password change.
- A minimal **Minha conta** page.

Out of scope: open registration, social sign-in, magic links, changing one's own email or deleting one's own account, and a member home. [Spec 009](009-multi-factor-authentication.md) covers the second factor.

## Shared rules for emailed links

| Rule | Value |
| --- | --- |
| Token | 32 random bytes. Store only its SHA-256 hash. |
| Lifetime | Invitation: 7 days. Email verification: 24 hours. Recovery: 60 minutes. |
| Use | Once. Consume it in the same transaction as the change. |
| Replacement | A new link for the same purpose cancels the previous one. |
| Opening the link | Changes nothing, because mail scanners open links. The person confirms with a form. |
| Page | `Referrer-Policy: no-referrer`, no third-party content, not cached. |
| Invalid, expired, used, or canceled | The same message, with the next step for that page. |

Build links from `PORTO_BETTER_AUTH_URL`, never from the request's `Host` header. Do not log the link or token.

## Invitations

| Method and path | Purpose | Success |
| --- | --- | --- |
| `GET /api/admin/invitations` | List with `status`, `limit`, and `cursor` | `200` |
| `POST /api/admin/invitations` | `email` and `group` (administrative role, default `member`) | `201` |
| `POST /api/admin/invitations/{id}/deliveries` | Send a new link and restart the 7 days | `201` |
| `DELETE /api/admin/invitations/{id}` | Cancel | `204` |

These paths require the administrative bearer token. Status is `pending`, `accepted`, `expired`, or `canceled`. Responses include the last delivery result, but never the token or link.

- **Who can invite whom** follows [Spec 001](001-admin-api.md): only an `owner` can invite an `owner`, and a `community_admin` does not see those invitations.
- An email that already has an account returns `409 email_in_use`. One with a pending invitation returns `409 invitation_pending`.
- If sending fails, keep the invitation, return `201` with `delivery: "failed"`, and let the administrator resend.
- Limit the installation to 100 invitation emails per hour. Above it, return `429`.

**Accepting:** the person sees the community name and the invited email, which cannot be edited, and enters a name and a password of 12–128 characters. One transaction creates the account, marks the email as verified, and consumes the token. Two simultaneous attempts create one account. For an administrative role, check again that the inviter could still grant it; otherwise the invitation is invalid.

The new account has **no grants**. The final page says that the account is ready and that the community defines its access. It does not sign the person in.

`POST /api/admin/users`, where an administrator sets the password, remains for automation. The panel uses invitations, except in an installation without email, where it still asks for a temporary password.

## Email verification

Accounts created by the seed or the API have unverified addresses, and an administrator changing an email makes it unverified again. An unverified address cannot receive a recovery link, because it may belong to someone else.

- An administrator sends a link with `POST /api/admin/users/{id}/email-verifications` (`201`), or the signed-in person sends it from **Minha conta**.
- Confirming marks that exact address as verified. The link stops working if the address changes first.
- When an administrator changes an email, notify the previous address if it was verified.

An administrator who can edit an account can therefore take it over by changing its email. The notice and the history make this visible; Spec 001 already protects owner accounts from a `community_admin`.

## Password recovery

1. From the sign-in page, the person enters an email. The answer is always the same: "Se houver uma conta com este e-mail, enviaremos um link."
2. Send a link only to an existing account with a verified address. Limit each account to 3 per hour, counted in the database. Reaching the limit does not change the answer.
3. The person sets a new password.

The response time must not reveal whether the account exists. Send after the response if ADR 002 confirms that the runtime supports it; otherwise use the same minimum response time for every request.

After a reset:

- End all of the account's browser sessions and notify connected clients through back-channel logout.
- Reject administrative bearer tokens issued before the change. They are stateless, so store the time of the change and compare it with `iat` when reading the current role.
- Keep the second factor. A reset does not bypass it.
- Email a notice without a link. The person signs in with the new password.

If recovery began during a connected application's sign-in, keep the validated authorization request through the flow and return to it.

## Minha conta

Requires a Porto browser session, using the direct sign-in from [Spec 008](008-admin-panel.md). It shows the name and email, and offers email verification, password change, second-factor settings, and sign-out. All operations use Server Actions; there is no REST API for them.

Changing the password requires the current one. It ends every other session, keeps this one, rejects older administrative tokens, and sends the notice.

## History

Record `invitation_sent`, `invitation_canceled`, `invitation_accepted`, `email_verified`, `email_changed`, `password_reset_requested`, `password_reset`, and `password_changed`. Record a recovery request for an unknown email without the address.

## Implementation decisions

- **Recovery time.** Every request with a well-formed address answers after 4 seconds. The send is abandoned after 3, so a slow provider neither reveals an account nor depends on work after the response, which is not proven on Azion. A send abandoned this way may still arrive, and its link works.
- **Delivery** is `sent` or `failed`. Email that is not configured counts as `failed`; the log names the missing variable.
- **Resending** works for pending and expired invitations. Whoever resends becomes the inviter whose permission is checked at acceptance. An accepted or canceled invitation returns `409 invitation_closed`.
- **Canceling** twice returns `204`. Canceling an accepted invitation returns `409 invitation_closed`.
- **Retention.** An invitation is deleted, with its address, once it has been accepted, canceled, or expired for longer than `PORTO_HISTORY_RETENTION_DAYS` (180 days by default). `pnpm db:purge-history` does this in the same run as the history ([Spec 007](007-authentication-history.md#retention)); pending invitations stay.
- **Verifying** an address that is already verified returns `409 email_already_verified`. A person can send their own verification link 3 times per hour.
- **Changing the password** needs a sign-in less than 12 hours old. Ten wrong current passwords in 15 minutes block the change for 15 minutes, counted apart from the second factor.
- **Administrative tokens** carry `iat` in milliseconds, so a token issued just before a password change is rejected and one issued just after works.
- **Return to the application** works while its signed request is valid, 10 minutes. After that, the person starts again from the application.
- Invitations for an `owner` are hidden from a `community_admin` in the history too.
- **Link pages** send `Referrer-Policy: no-referrer` as a response header, and remove the token from the address and the history entry once loaded. Only the request that opens the link carries the token in its address, so an ingress access log can still record it.
- **Minha conta** asks for a new sign-in when the session is older than 12 hours, because changes there need a recent one.

Known limits: a sign-in that checked the old password in the instant before a reset can still create a session; an access token that an application already holds works until it expires, as after any sign-out ([ADR 001](../adr/001-access-model.md)); and recovery requests depend on a rate limit at the ingress, as sign-in does, because each one adds an event. On Azion, the firewall rule in `azion.config.cjs` covers every `POST` outside `/oauth/`, so it includes recovery; it is not deployed yet.

## Interface requirements

Mobile first, in Brazilian Portuguese, following the [design direction](../design-system.md). Keep labels visible, link errors to their fields, move focus to an error summary, allow password managers and pasting, and support keyboard use. Preserve typed values other than passwords after an error. Use the Porto default appearance; white-label comes later.

The Figma member frames are the reference for [sign-in errors](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-2853), [recovery](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-2937), [recovery confirmation](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-2970), [Minha conta](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-3782), and [password change](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-3852). Differences for the MVP:

- Remove "Criar conta" from sign-in, because joining requires an invitation. The [registration frame](https://www.figma.com/design/Hl3qN1BFjUgASgUlKnFDgJ?node-id=2-2894) can be adapted for accepting one.
- Passwords need 12 characters, not the 8 shown.
- Name and email are read-only in **Minha conta**; an administrator changes them.
- Remove the Início and Assinatura navigation, the community list, and all plan content.
- Sign-in text must not promise access through a subscription. Say that the person returns to the application after signing in.

## Acceptance criteria

1. An invited person accepts, signs in to a connected application, and has no access to protected resources until an administrator grants it.
2. A link works once. Expired, canceled, replaced, and used links change nothing. Opening a link without confirming changes nothing.
3. A `community_admin` cannot invite an owner. An administrative invitation is invalid after its inviter loses that permission.
4. Recovery gives the same answer, in comparable time, for known, unknown, unverified, and rate-limited addresses.
5. After a reset, old sessions, old administrative tokens, and the old password fail, and connected clients are notified.
6. Recovery started from an application returns the person to it after sign-in.
7. No log, API response, or history event contains a link or token.
8. Sign-in still works when email is not configured or the provider is down.

## Tests

- **Unit:** token rules, status calculation, message content, and limits.
- **Integration:** single use under concurrency, session and token revocation, role checks at acceptance, redaction, and the provider contract against a local HTTP server.
- **End to end:** accept an invitation, and recover a password from an application's sign-in, both using the local outbox.
