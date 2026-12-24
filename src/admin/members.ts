// What the member screens show, derived from the domain results. No I/O.
import { groups, type Group } from "../identity/groups";

export type MemberFilters = {
  q?: string; group?: Group; memberGroupId?: string; resourceId?: string;
  access?: "none"; directResourceId?: string; cursor?: string;
};
type SearchParams = Record<string, string | string[] | undefined>;

/** The list's filters live in the URL. A value the list cannot use is ignored, not an error. */
export function parseMemberFilters(params: SearchParams): MemberFilters {
  const read = (name: string, max: number) => {
    const value = params[name];
    const text = typeof value === "string" ? value.trim() : "";
    return text && text.length <= max ? text : undefined;
  };
  const group = read("group", 32);
  const filters: MemberFilters = {
    q: read("q", 254),
    group: groups.find((candidate) => candidate === group),
    memberGroupId: read("memberGroupId", 128),
    resourceId: read("resourceId", 128),
    access: read("access", 4) === "none" ? "none" : undefined,
    directResourceId: read("directResourceId", 128),
    cursor: read("cursor", 1024),
  };
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined));
}

export function membersHref(filters: MemberFilters) {
  const query = new URLSearchParams(filters as Record<string, string>).toString();
  return query ? `/admin/members?${query}` : "/admin/members";
}

export const roleNames: Record<Group, string> = {
  owner: "Proprietário", community_admin: "Administrador da comunidade", member: "Nenhum",
};

type Reason = { type: "direct"; grantId: string }
  | { type: "member_group"; grantId: string; memberGroup: { id: string; name: string } };

export const grantReasons = (reasons: Reason[]) =>
  reasons.map((reason) => reason.type === "direct" ? "Concessão manual" : `Grupo ${reason.memberGroup.name}`);

export function unlockText(groupNames: string[]) {
  if (!groupNames.length) return "Requer uma concessão manual";
  if (groupNames.length === 1) return `Requer o grupo ${groupNames[0]} ou uma concessão manual`;
  const list = `${groupNames.slice(0, -1).join(", ")} ou ${groupNames.at(-1)}`;
  return `Requer o grupo ${list}, ou uma concessão manual`;
}
