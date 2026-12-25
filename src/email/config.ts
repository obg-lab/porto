import { z } from "zod";

// ADR 002. Reading this never throws: email that is not configured must not stop sign-in or start-up.

type Env = Record<string, string | undefined>;
type Shared = { from: string; origin: string; community: string };
export type EmailConfig = Shared & ({ provider: "resend"; apiKey: string } | { provider: "outbox" });
/** `variable` is the name to fix. It never carries the value. */
export type EmailNotConfigured = { provider: undefined; variable: `PORTO_${string}` };

const address = z.email();
const origin = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && url.origin === value.replace(/\/$/, "");
});

/** `address` or `Name <address>`, on one line. */
function sender(value: string | undefined) {
  const from = value?.trim() ?? "";
  const bare = /^[^<>\r\n]*<([^<>\r\n]+)>$/.exec(from)?.[1] ?? from;
  return address.safeParse(bare).success ? from : undefined;
}

export function emailConfig(env: Env = process.env): EmailConfig | EmailNotConfigured {
  const missing = (variable: `PORTO_${string}`): EmailNotConfigured => ({ provider: undefined, variable });
  const provider = env.PORTO_EMAIL_PROVIDER?.trim();
  if (provider !== "resend" && provider !== "outbox") return missing("PORTO_EMAIL_PROVIDER");
  // The outbox writes live links to disk. It runs only where NODE_ENV says so, and never in a production
  // build: Next replaces the literal `process.env.NODE_ENV` there, whatever the runtime sets.
  if (provider === "outbox"
    && (process.env.NODE_ENV === "production" || (env.NODE_ENV !== "development" && env.NODE_ENV !== "test"))) {
    return missing("PORTO_EMAIL_PROVIDER");
  }
  const site = origin.safeParse(env.PORTO_BETTER_AUTH_URL?.trim());
  if (!site.success) return missing("PORTO_BETTER_AUTH_URL");
  const shared = { origin: new URL(site.data).origin, community: env.PORTO_COMMUNITY_NAME?.trim() || "Porto" };
  if (provider === "outbox") {
    return { provider, from: sender(env.PORTO_EMAIL_FROM) ?? "Porto <porto@localhost>", ...shared };
  }
  // Printable ASCII only: a header value that fetch rejects would be quoted in its error.
  const apiKey = env.PORTO_EMAIL_API_KEY?.trim() ?? "";
  if (!/^[\x21-\x7e]+$/.test(apiKey)) return missing("PORTO_EMAIL_API_KEY");
  const from = sender(env.PORTO_EMAIL_FROM);
  if (!from) return missing("PORTO_EMAIL_FROM");
  return { provider, apiKey, from, ...shared };
}
