import { randomUUID } from "node:crypto";
import { type EmailOptions, sendEmail } from "../email";
import { type LinkPurpose, linkPath } from "./links";

const messageKind = {
  invitation: "invitation", email_verification: "email_verification", password_recovery: "password_recovery",
} as const;

/** `sendEmail` never throws; anything but "sent" counts as failed, including email that is not configured. */
export async function sendLink(
  purpose: LinkPurpose, to: string, link: { id: string; token: string }, options?: EmailOptions,
) {
  const result = await sendEmail(
    { to, message: { kind: messageKind[purpose], path: linkPath(purpose, link.token) }, idempotencyKey: link.id }, options);
  return result.status === "sent" ? "sent" as const : "failed" as const;
}

/** A message without a link. The change it reports is already committed, so its result changes nothing. */
export async function sendNotice(kind: "password_changed" | "email_changed", to: string, options?: EmailOptions) {
  await sendEmail({ to, message: { kind }, idempotencyKey: randomUUID() }, options);
}
