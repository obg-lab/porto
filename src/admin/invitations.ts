// The invitation list (Spec 005): filters kept in the URL, and statuses in words.
import { type InvitationStatus, invitationStatuses } from "../accounts/status";

export const statusNames: Record<InvitationStatus, string> = {
  pending: "Pendente", accepted: "Aceito", expired: "Expirado", canceled: "Cancelado",
};

export type InvitationFilters = { status?: InvitationStatus; cursor?: string };

export function parseInvitationFilters(params: Record<string, string | string[] | undefined>): InvitationFilters {
  const status = invitationStatuses.find((value) => value === params.status);
  const { cursor } = params;
  return { ...(status ? { status } : {}), ...(typeof cursor === "string" && cursor ? { cursor } : {}) };
}

export function invitationsHref(filters: InvitationFilters = {}) {
  const query = new URLSearchParams(filters).toString();
  return query ? `/admin/members/invitations?${query}` : "/admin/members/invitations";
}
