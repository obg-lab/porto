# ADR 002 — Transactional email

**Status:** Accepted, 2026-12-23, with Resend as the first provider. The module `src/email` is implemented and tested against a local server; [Spec 005](../specs/005-member-accounts.md) uses it, and sending from Azion still needs a test.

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

- Quotas belong to the provider's plan and are shared by every message. Resend's [free plan](https://resend.com/docs/knowledge-base/account-quotas-and-limits), checked on 2026-12-24, allows 100 emails per day and 3,000 per month and answers `429` above that. Porto's own limit of 100 invitations per hour does not protect that quota: a day's invitations can use up what password recovery needs.
- A sender on `resend.dev` [delivers only to the Resend account's own address](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain); others get `403`. Resend also [refuses requests without a `User-Agent`](https://resend.com/docs/knowledge-base/403-error-1010), so Porto sends `porto`.

## To validate

- A real message sent from the deployed Azion function within the time limit.
- Whether work can continue after the response in that runtime. Spec 005 uses this to hide timing differences.

## Evidence: work after the response (2026-12-24)

**Observed, local only.** A temporary Next.js 16.0.10 application, outside the repository, was built with `azion build` (Azion CLI 4.29.0, `opennextjs` preset) and served by `azion dev`.

| Case | Response | Work ran |
| --- | --- | --- |
| Route handler, `after()` waiting 3 s | 15 ms | 3.0 s after the response |
| Route handler, `after()` waiting 15 s | 10 ms | 15.0 s after the response |
| Server Action, `after()` waiting 3 s | 30 ms | 3.0 s after the response |
| Control: un-awaited promise without `after()`, 3 s | 12 ms | 3.0 s after the response |

The control also completed, so `azion dev` keeps the process alive whether or not the runtime is told about pending work. This shows that `after()` does not delay the response or fail here. It does not show that the deployed runtime keeps the function alive.

In the same probe, `sendEmail` ran against a local HTTP server and returned the expected results for 200, 302, 429, no answer (timeout), and a closed port.

**Documented or read in code, not observed on Azion.**

- Azion's [handlers reference](https://www.azion.com/en/documentation/devtools/runtime/api-reference/handlers/) says `ctx.waitUntil(promise)` "extends the execution until `promise` settles". Its [limits page](https://www.azion.com/en/documentation/platform/functions/limits/) gives 2 s of CPU time per invocation and a 120 s response time, and states no limit for work after the response.
- The installed Azion OpenNext wrapper (`@aziontech/opennextjs-azion`) passes `ctx.waitUntil` to OpenNext 4.1.15, which exposes it to Next.js as the request context that [`after`](https://nextjs.org/docs/app/api-reference/functions/after) uses.
- Next.js describes `after` as best-effort: no retry, and the work stops if the server stops.

**Conclusion.** The integration path exists and behaves locally, but the question stays open until a deployed function shows delayed work completing. Until then, Spec 005 recovery can rely only on the same minimum response time for every request.
