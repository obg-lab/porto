export const groups = ["owner", "community_admin", "member"] as const;
export type Group = (typeof groups)[number];
