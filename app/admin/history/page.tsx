import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  findPeople, type HistoryFilters, historyHref, loadHistory, outcomeOptions, parseHistoryFilters, typeOptions,
} from "@/src/admin/history";
import { AccessDenied } from "../_components/access-denied";
import { CheckIcon } from "../_components/icons";
import { LocalTime } from "../_components/local-time";
import { requireAdmin, services } from "../_server";
import { HistoryFilterForm } from "./filters";
import { UtcSwitch } from "./utc";
import "./history.css";

export const metadata: Metadata = { title: "Histórico" };

type Admin = NonNullable<Awaited<ReturnType<typeof requireAdmin>>>;
type Person = Awaited<ReturnType<typeof findPeople>>[number];
type Search = { query?: string; error?: string; matches: Person[] };

const outcomeIcons: Record<string, React.ReactNode> = {
  success: <CheckIcon />,
  failure: <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"><path d="M5 5l10 10M15 5 5 15" /></svg>,
  pending: <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"><path d="M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM10 6.5V10l2.5 1.5" /></svg>,
};

async function History({ admin, filters, periodError, search }: {
  admin: Admin; filters: HistoryFilters; periodError?: string; search: Search;
}) {
  // An impossible period is explained by its field; the list ignores its end until it is fixed.
  const data = await loadHistory(await services(), admin.actorId, periodError ? { ...filters, to: undefined } : filters);
  const { cursor, ...criteria } = filters;
  const filtered = Object.keys(criteria).length > 0;

  return (
    <>
      <HistoryFilterForm key={`${historyHref(criteria)} ${search.query ?? ""}`} filters={filters} periodError={periodError}
        personQuery={search.query} personError={search.error} personName={data.personName}
        categories={typeOptions} outcomes={outcomeOptions} applications={data.applications} />
      {search.matches.length ? (
        <section className="card" aria-labelledby="people-title">
          <h2 id="people-title">Escolha a pessoa</h2>
          <ul className="people">
            {search.matches.map((person) => (
              <li key={person.id}>
                <Link href={historyHref({ ...criteria, userId: person.id })}>{person.name}</Link>
                <span className="muted">{person.email}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.restarted ? (
        <p className="notice warning" role="status">Essa página do histórico não existe mais. Mostrando os eventos mais recentes.</p>
      ) : null}
      {data.rows.length ? (
        <UtcSwitch>
          <div className="table-card">
            <table className="rows history" role="table">
              <caption className="sr-only">Eventos, do mais recente ao mais antigo</caption>
              <thead role="rowgroup">
                <tr role="row">
                  {["Horário", "Evento", "Pessoa", "Aplicativo", "Resultado"].map((title) => (
                    <th key={title} role="columnheader" scope="col">{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody role="rowgroup">
                {data.rows.map((row) => (
                  <tr role="row" key={row.id}>
                    <td role="cell" data-label="Horário" className="when">
                      <LocalTime value={row.occurredAt} />
                      <span className="utc">{row.occurredAt.replace("T", " ").replace("Z", " UTC")}</span>
                    </td>
                    <th role="rowheader" scope="row">{row.text}</th>
                    <td role="cell" data-label="Pessoa">
                      {row.person ? <Link href={historyHref({ ...criteria, userId: row.person.id })}>{row.person.name}</Link> : "Nenhuma"}
                    </td>
                    <td role="cell" data-label="Aplicativo">
                      {row.application ? (
                        <>
                          <Link href={historyHref({ ...criteria, clientId: row.application.id })}>{row.application.name}</Link>
                          {row.application.name === "Aplicativo excluído" ? <code>{row.application.id}</code> : null}
                        </>
                      ) : "Nenhum"}
                    </td>
                    <td role="cell" data-label="Resultado">
                      <span className={`status ${row.outcome === "success" ? "granted" : row.outcome === "failure" ? "failed" : "blocked"}`}>
                        {outcomeIcons[row.outcome]} {outcomeOptions.find((option) => option.value === row.outcome)!.label}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" role="status">{data.rows.length === 1 ? "1 evento nesta página" : `${data.rows.length} eventos nesta página`}</p>
        </UtcSwitch>
      ) : filtered ? (
        <div className="empty" role="status">
          <p>Nenhum evento corresponde aos filtros.</p>
          <Link className="button secondary" href="/admin/history">Limpar filtros</Link>
        </div>
      ) : (
        <div className="empty" role="status">
          <p>Nenhum evento ainda. Entradas, saídas e mudanças de acesso aparecem aqui.</p>
        </div>
      )}
      {cursor || data.nextCursor ? (
        <nav className="pages" aria-label="Páginas">
          {cursor ? <Link className="button secondary" href={historyHref(criteria)}>Voltar ao início</Link> : null}
          {data.nextCursor ? <Link className="button secondary" href={historyHref({ ...criteria, cursor: data.nextCursor })}>Próxima página</Link> : null}
        </nav>
      ) : null}
    </>
  );
}

export default async function HistoryPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const { filters, errors } = parseHistoryFilters(params);
  const admin = await requireAdmin(historyHref(filters));
  if (!admin) return <AccessDenied />;

  const query = typeof params.person === "string" ? params.person.trim().slice(0, 254) : "";
  const search: Search = { matches: [] };
  if (query) {
    const matches = await findPeople(await services(), admin.actorId, query);
    const others = { ...filters, userId: undefined, cursor: undefined };
    const kept = Object.fromEntries(Object.entries(others).filter(([, value]) => value)) as HistoryFilters;
    if (matches.length === 1) redirect(historyHref({ ...kept, userId: matches[0].id }));
    Object.assign(search, matches.length
      ? { query, matches } : { query, error: "Nenhuma conta encontrada com esse nome ou e-mail." });
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Histórico</h1>
          <p className="lead">Quem entrou, quem saiu e quem mudou um acesso. Horários no seu fuso.</p>
        </div>
      </div>
      <Suspense fallback={<div className="skeleton" role="status"><span className="sr-only">Carregando eventos…</span></div>}>
        <History admin={admin} filters={filters} periodError={errors.to} search={search} />
      </Suspense>
    </>
  );
}
