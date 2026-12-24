// The Histórico screen (Spec 008): Spec 007 filters kept in the URL, and events in words.
import { categories, categoryOf, type EventType, historyFilter, typesIn } from "../history/input";
import { IdentityError } from "../identity/service";
import type { AppServices } from "./apps";
import { describeEvent } from "./events";

type Category = ReturnType<typeof categoryOf>;

const categoryLabels: Record<Category, string> = {
  authentication: "Entradas e saídas", access: "Acessos e grupos", account: "Contas", client: "Aplicativos",
  mfa: "Segundo fator",
};

// A type without a label fails tsc.
const typeLabels: Record<EventType, string> = {
  porto_sign_in: "Entrada no Porto",
  federated_sign_in: "Entrada em aplicativo",
  admin_sign_in: "Entrada na API de administração",
  porto_sign_out: "Saída do Porto",
  client_sign_out: "Encerramento de sessão em aplicativo",
  access_granted: "Concessão manual criada",
  access_revoked: "Concessão manual removida",
  member_group_joined: "Entrada em grupo de membros",
  member_group_left: "Saída de grupo de membros",
  client_registered: "Aplicativo registrado",
  client_updated: "Aplicativo alterado",
  client_disabled: "Aplicativo desativado",
  client_enabled: "Aplicativo reativado",
  client_secret_replaced: "Segredo trocado",
  client_deleted: "Aplicativo excluído",
  mfa_enabled: "Segundo fator ativado",
  mfa_replaced: "Segundo fator trocado",
  mfa_disabled: "Segundo fator removido",
  mfa_reset: "Segundo fator redefinido",
  mfa_recovery_code_used: "Código de recuperação usado",
  mfa_recovery_codes_created: "Novos códigos de recuperação",
  mfa_failed: "Código do segundo fator recusado",
  mfa_locked: "Segundo fator bloqueado",
  invitation_sent: "Convite enviado",
  invitation_canceled: "Convite cancelado",
  invitation_accepted: "Convite aceito",
  email_verified: "E-mail confirmado",
  email_changed: "E-mail alterado",
  password_reset_requested: "Recuperação de senha pedida",
  password_reset: "Senha redefinida",
  password_changed: "Senha alterada",
};

/** The choices of the category and type filters. A category with no event type yet is left out. */
export const typeOptions = categories.map((category) => ({
  value: category, label: categoryLabels[category],
  types: typesIn(category).map((type) => ({ value: type, label: typeLabels[type] })),
})).filter((category) => category.types.length);

export const outcomeOptions = [
  { value: "success", label: "Concluído" }, { value: "failure", label: "Falhou" }, { value: "pending", label: "Pendente" },
];

export const filterNames = ["category", "type", "outcome", "userId", "clientId", "from", "to", "cursor"] as const;
export type HistoryFilters = Partial<Record<typeof filterNames[number], string>>;
type SearchParams = Record<string, string | string[] | undefined>;

/** A value the list cannot use is ignored; an impossible period is explained next to its field. */
export function parseHistoryFilters(params: SearchParams) {
  const filters: HistoryFilters = {};
  const errors: { to?: string } = {};
  for (const name of filterNames) {
    const value = params[name];
    if (typeof value === "string" && value && historyFilter.shape[name].safeParse(value).success) filters[name] = value;
  }
  if (filters.type && filters.category && categoryOf(filters.type as EventType) !== filters.category) delete filters.category;
  if (filters.from && filters.to && new Date(filters.from) >= new Date(filters.to)) {
    errors.to = "O fim do período precisa ser depois do início.";
  }
  return { filters, errors };
}

export function historyHref(filters: HistoryFilters) {
  const query = new URLSearchParams(filters as Record<string, string>).toString();
  return query ? `/admin/history?${query}` : "/admin/history";
}

export async function loadHistory(services: AppServices, actorId: string, filters: HistoryFilters) {
  const list = (query: HistoryFilters) => services.history.list(actorId, historyFilter.parse(query));
  let restarted = false;
  const [page, apps, person] = await Promise.all([
    list(filters).catch((error) => {
      // An edited cursor, or one whose event was purged.
      if (!filters.cursor || !(error instanceof IdentityError) || error.status !== 400) throw error;
      restarted = true;
      return list({ ...filters, cursor: undefined });
    }),
    services.clients.list(actorId, { limit: 100 }),
    filters.userId ? services.identity.get(actorId, filters.userId).catch((error) => {
      if (error instanceof IdentityError && error.code === "user_not_found") return null;
      throw error;
    }) : null,
  ]);
  return {
    rows: page.events.map((event) => ({
      id: event.id, occurredAt: event.occurredAt, type: event.type, outcome: event.outcome, text: describeEvent(event),
      person: event.account ? { id: event.account.id, name: event.account.name ?? "Conta excluída" } : null,
      application: event.client ? { id: event.client.id, name: event.client.name ?? "Aplicativo excluído" } : null,
    })),
    nextCursor: page.nextCursor,
    restarted,
    personName: person?.name ?? null,
    applications: apps.clients.map((client) => ({ id: client.client_id, name: client.name })),
  };
}

export async function findPeople({ identity }: AppServices, actorId: string, q: string) {
  const { users } = await identity.list(actorId, { q: q.slice(0, 254), limit: 10 });
  return users.map(({ id, name, email }) => ({ id, name, email }));
}
