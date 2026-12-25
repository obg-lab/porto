export const invitationStatuses = ["pending", "accepted", "expired", "canceled"] as const;
export type InvitationStatus = typeof invitationStatuses[number];

export function invitationStatus(
  row: { acceptedAt: Date | null; canceledAt: Date | null; expiresAt: Date }, now = new Date(),
): InvitationStatus {
  if (row.acceptedAt) return "accepted";
  if (row.canceledAt) return "canceled";
  return row.expiresAt > now ? "pending" : "expired";
}
