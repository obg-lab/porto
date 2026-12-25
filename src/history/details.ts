import { z } from "zod";
import type { EventType } from "./input";

// Only the documented fields of each type leave Porto. A missing or unexpected value is left out.
const text = z.string().max(2048).optional().catch(undefined);
const none = z.object({});
const grant = z.object({ grantId: text, resourceId: text, memberGroupId: text });
const membership = z.object({ memberGroupId: text });
const invited = z.object({ invitationId: text, group: text });

const detailsByType: Record<EventType, z.ZodType<Record<string, string | undefined>>> = {
  porto_sign_in: none,
  federated_sign_in: none,
  admin_sign_in: none,
  porto_sign_out: none,
  // Why Porto ended the client session, when it was not a sign-out.
  client_sign_out: z.object({ reason: z.string().regex(/^[a-z_]{1,64}$/).optional().catch(undefined) }),
  access_granted: grant,
  access_revoked: grant,
  member_group_joined: membership,
  member_group_left: membership,
  client_registered: none,
  // Spec 006: the names of the changed fields, never their values.
  client_updated: z.object({ changedFields: z.string().regex(/^[A-Za-z,]{1,256}$/).optional().catch(undefined) }),
  client_disabled: none,
  client_enabled: none,
  client_secret_replaced: none,
  client_deleted: none,
  mfa_enabled: none,
  mfa_replaced: none,
  mfa_disabled: none,
  // Set when the operator command reset an owner, which has no actor.
  mfa_reset: z.object({ via: z.literal("operator").optional().catch(undefined) }),
  mfa_recovery_code_used: none,
  mfa_recovery_codes_created: none,
  mfa_failed: none,
  mfa_locked: none,
  invitation_sent: invited,
  invitation_canceled: invited,
  invitation_accepted: invited,
  email_verified: none,
  email_changed: none,
  password_reset_requested: none,
  password_reset: none,
  password_changed: none,
};

export function eventDetails(type: EventType, stored: unknown) {
  const result = detailsByType[type].safeParse(stored ?? {});
  const entries = Object.entries(result.success ? result.data : {});
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== undefined));
}
