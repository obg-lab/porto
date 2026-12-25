// Who a change in access affects, from a Spec 004 preview.
export type ChangeKind = "grant" | "revoke" | "join" | "leave";
type Pair = { userId: string; resourceId: string };
export type Preview = { gained: Pair[]; lost: Pair[]; gainedTotal: number; lostTotal: number; otherAccounts: number };
export type Affected = { count: number; listed: boolean; people: { id: string; name: string; resources: string[] }[] };
export type Impact = { gained: Affected; lost: Affected; otherAccounts: number; unlisted: number };

function affected(pairs: Pair[], total: number, people: Map<string, string>, resources: Map<string, string>): Affected {
  const byPerson = new Map<string, string[]>();
  for (const { userId, resourceId } of pairs) {
    byPerson.set(userId, [...byPerson.get(userId) ?? [], resources.get(resourceId) ?? "Recurso excluído"]);
  }
  const list = [...byPerson].map(([id, names]) => ({
    id, name: people.get(id) ?? "Conta excluída", resources: names.sort((a, b) => a.localeCompare(b, "pt-BR")),
  })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  // A truncated list only happens for changes to one resource, where each pair is a different person.
  const listed = total <= pairs.length;
  return { count: listed ? list.length : total, listed, people: list };
}

export function impactOf(preview: Preview, people: Map<string, string>, resources: Map<string, string>): Impact {
  const gained = affected(preview.gained, preview.gainedTotal, people, resources);
  const lost = affected(preview.lost, preview.lostTotal, people, resources);
  return {
    gained, lost, otherAccounts: preview.otherAccounts,
    unlisted: gained.count - gained.people.length + lost.count - lost.people.length,
  };
}

const who = ({ count, people }: Affected) => count === 1 && people[0] ? people[0].name : `${count} pessoas`;

const unchanged: Record<ChangeKind, string> = {
  grant: "Salvar concessão", revoke: "Remover concessão", join: "Adicionar ao grupo", leave: "Remover do grupo",
};

export function confirmLabel(kind: ChangeKind, { gained, lost }: Impact) {
  if (gained.count && lost.count) return `Salvar: ${gained.count} ganham e ${lost.count} perdem acesso`;
  if (gained.count) return `Dar acesso a ${who(gained)}`;
  if (lost.count) return `Remover acesso de ${who(lost)}`;
  return unchanged[kind];
}
