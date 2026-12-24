// Transactional email (ADR 002). One attempt, no retry, and no exception: callers store the result.
// Nothing here logs an address, a link, a token or the API key, and error objects are never logged.
import { errorCategory, log } from "../logging";
import { emailConfig, type EmailConfig } from "./config";
import { composeEmail, type EmailMessage } from "./messages";

export type { EmailMessage };

export type Email = {
  to: string;
  message: EmailMessage;
  /** 1–256 printable ASCII characters naming this delivery. The provider sees it: no address or token. */
  idempotencyKey: string;
};

export type EmailFailure =
  | "invalid_message" // The address, key or link path was refused before sending.
  | "rejected" // The provider refused the request (other 4xx).
  | "unauthorized" // 401 or 403: the API key, or a sending domain that is not verified.
  | "rate_limited" // 429: too many requests, or the quota is used up.
  | "provider_error" // 5xx, or an unexpected answer.
  | "timeout" // No answer in time. The provider may still have accepted the message.
  | "unreachable"
  | "outbox_error";

/** "sent" means the provider accepted the message, never that it was delivered. */
export type EmailResult =
  | { status: "sent" }
  | { status: "failed"; category: EmailFailure }
  | { status: "not_configured" };

/** For tests. Production passes none of these. */
export type EmailOptions = {
  env?: Record<string, string | undefined>;
  fetch?: typeof globalThis.fetch;
  endpoint?: string;
  timeoutMs?: number;
  outboxDir?: string;
};

type Composed = NonNullable<ReturnType<typeof composeEmail>>;
type Failure = { category: EmailFailure; status?: number; cause?: string };

const resendEndpoint = "https://api.resend.com/emails";
const recipient = /^[^\s,;<>"()]+@[^\s,;<>"()]+$/;
const key = /^[\x20-\x7e]{1,256}$/;

async function resend(config: EmailConfig & { provider: "resend" }, email: Email, content: Composed,
  options: EmailOptions): Promise<Failure | undefined> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 10_000);
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(options.endpoint ?? resendEndpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        "User-Agent": "porto", // Resend refuses a request without one.
        "Idempotency-Key": email.idempotencyKey,
      },
      body: JSON.stringify({ from: config.from, to: [email.to], ...content }),
      redirect: "manual", // Never follow one with the key.
      signal,
    });
  } catch (error) {
    return { category: signal.aborted ? "timeout" : "unreachable", cause: errorCategory(error) };
  }
  // The answer's text can quote the request, so only its status is read.
  await response.body?.cancel().catch(() => {});
  if (response.ok) return undefined;
  const { status } = response;
  if (status === 401 || status === 403) return { category: "unauthorized", status };
  if (status === 429) return { category: "rate_limited", status };
  return { category: status >= 400 && status < 500 ? "rejected" : "provider_error", status };
}

/** Development and tests only: `emailConfig` refuses this provider anywhere else. */
async function writeToOutbox(from: string, email: Email, content: Composed, dir: string): Promise<Failure | undefined> {
  try {
    // Loaded only here, so sending needs no Node API.
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(`${dir}/.gitignore`, "*\n");
    const createdAt = new Date().toISOString();
    const file = `${dir}/${createdAt.replaceAll(":", "-")}-${crypto.randomUUID()}.json`;
    const record = { createdAt, kind: email.message.kind, idempotencyKey: email.idempotencyKey, from, to: email.to, ...content };
    await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  } catch (error) {
    return { category: "outbox_error", cause: errorCategory(error) };
  }
}

export async function sendEmail(email: Email, options: EmailOptions = {}): Promise<EmailResult> {
  const { kind } = email.message;
  const config = emailConfig(options.env);
  if (!config.provider) {
    log("warn", "email.not_configured", { kind, variable: config.variable });
    return { status: "not_configured" };
  }
  const content = composeEmail(email.message, config);
  let failure: Failure | undefined;
  if (!content || !recipient.test(email.to) || !key.test(email.idempotencyKey)) {
    failure = { category: "invalid_message" };
  } else if (config.provider === "outbox") {
    failure = await writeToOutbox(config.from, email, content, options.outboxDir ?? ".porto-outbox");
  } else {
    failure = await resend(config, email, content, options);
  }
  if (!failure) {
    log("info", "email.sent", { kind, provider: config.provider });
    return { status: "sent" };
  }
  log("warn", "email.send_failed", { kind, provider: config.provider, ...failure });
  return { status: "failed", category: failure.category };
}
