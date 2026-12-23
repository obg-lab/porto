# ADR 002 — Transactional email

**Status:** Accepted, 2026-12-23, with Resend as the first provider. Not implemented; sending from Azion still needs a test.

## Context

Invitations and password recovery in [Spec 005](../specs/005-member-accounts.md) depend on email. Porto sends none today. It runs as short-lived functions on Azion, has no background worker, and must also be installable without Azion.

## Decision

1. Send through a provider's **HTTPS API** using `fetch`, behind a small `sendEmail` interface owned by Porto. Messages contain plain text and simple HTML.
2. Support one provider first: **Resend**. One authenticated request sends a message, and no SDK is needed. Check its current limits, price, and data terms before production use.
3. Configure it with `PORTO_EMAIL_PROVIDER`, `PORTO_EMAIL_API_KEY`, and `PORTO_EMAIL_FROM`. If they are missing, email features fail with a clear error, while sign-in keeps working.
4. For local development, `PORTO_EMAIL_PROVIDER=outbox` writes messages to a Git-ignored folder. Porto refuses to use it when `NODE_ENV=production`.
5. Make one attempt with a 10-second limit. Do not retry automatically; the person or administrator can resend.

## Alternatives

- **SMTP.** Works with almost any provider and suits self-hosting, but needs raw TCP connections, which have not been verified in the Azion runtime. It can be a second implementation of the same interface.
- **Several providers now.** More choice, but more to test before there is a user for it.
- **Show links to the administrator instead of sending email.** No dependency, but the administrator would handle links that set another person's password, and acceptance would not prove control of the address.
- **A queue with retries.** More reliable, but needs a worker Porto does not have.

## Consequences

- The operator needs a provider account and a verified sending domain.
- The provider receives recipients' addresses, names, and single-use links. The installation guide must say so.
- A successful API response means the provider accepted the message, not that it was delivered. The interface says "sent", never "delivered".
- Links must not appear in logs. Extend the existing log redaction and test it.

## To validate

- A real message sent from the deployed Azion function within the time limit.
- Whether work can continue after the response in that runtime. Spec 005 uses this to hide timing differences.
