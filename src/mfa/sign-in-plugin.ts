// The two halves of a browser sign-in with a second factor. They run inside Better Auth so that the
// origin check, rate limit, and OAuth continuation apply to them as they do to a password sign-in. Neither
// path is exposed over HTTP: `federation.handle` allows only the OIDC operations.
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { challengeLifetime, type Factors } from "./factors";

export const pendingCookie = "mfa_pending";

// `oauth_query` is read by the OAuth provider, which verifies its signature before the endpoint runs.
const oauthQuery = z.string().max(4096).optional();

export function secondFactorSignIn(factors: Factors) {
  return {
    id: "porto-second-factor",
    endpoints: {
      startSecondFactor: createAuthEndpoint("/sign-in/mfa-pending", {
        method: "POST",
        body: z.object({ email: z.string(), password: z.string(), oauth_query: oauthQuery, return_to: z.string().optional() }),
      }, async (ctx) => {
        const record = await ctx.context.internalAdapter.findUserByEmail(ctx.body.email, { includeAccounts: true });
        const hash = record?.accounts.find((entry) => entry.providerId === "credential")?.password;
        if (!record || !hash || !(await ctx.context.password.verify({ hash, password: ctx.body.password }))) {
          throw new APIError("UNAUTHORIZED", { message: "Invalid email or password" });
        }
        const token = await factors.startChallenge(record.user.id,
          { oauthQuery: ctx.body.oauth_query ?? null, returnTo: ctx.body.return_to ?? null });
        const cookie = ctx.context.createAuthCookie(pendingCookie, { maxAge: challengeLifetime / 1000 });
        ctx.setCookie(cookie.name, token, cookie.attributes);
        return ctx.json({ status: "mfa_required" as const });
      }),
      completeSecondFactor: createAuthEndpoint("/sign-in/mfa", {
        method: "POST",
        body: z.object({ token: z.string(), code: z.string().optional(), recoveryCode: z.string().optional(), oauth_query: oauthQuery }),
      }, async (ctx) => {
        const result = await factors.completeChallenge(ctx.body.token, ctx.body);
        if (result.status !== "ok") return ctx.json(result);
        const user = await ctx.context.internalAdapter.findUserById(result.userId);
        const session = user && await ctx.context.internalAdapter.createSession(user.id);
        if (!user || !session) throw new APIError("INTERNAL_SERVER_ERROR");
        await factors.markSession(session.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ status: "ok" as const });
      }),
    },
  } satisfies BetterAuthPlugin;
}
