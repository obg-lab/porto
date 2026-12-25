// Spec 008 navigation. A page is linked only once it exists: set `ready` when you build it.
const items = [
  { href: "/admin", label: "Visão geral", ready: true },
  { href: "/admin/members", label: "Membros", ready: true },
  { href: "/admin/access", label: "Grupos e recursos", ready: true },
  { href: "/admin/apps", label: "Aplicativos", ready: true },
  { href: "/admin/history", label: "Histórico", ready: true },
];

export const navigation = () => items.filter((item) => item.ready).map(({ href, label }) => ({ href, label }));

export const communityName = (env: Record<string, string | undefined> = process.env) =>
  env.PORTO_COMMUNITY_NAME?.trim() || "Sua comunidade";
