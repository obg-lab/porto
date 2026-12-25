"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import type { HistoryFilters } from "@/src/admin/history";
import { MoreFilters } from "../_components/more-filters";

type Option = { value: string; label: string };
type Props = {
  filters: HistoryFilters;
  periodError?: string;
  personQuery?: string;
  personError?: string;
  personName: string | null;
  categories: (Option & { types: Option[] })[];
  outcomes: Option[];
  applications: { id: string; name: string }[];
};

/** A time in the viewer's zone as a `datetime-local` field takes it. */
function localValue(iso: string) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const href = (params: Record<string, string>) => {
  const query = new URLSearchParams(params).toString();
  return query ? `/admin/history?${query}` : "/admin/history";
};

export function HistoryFilterForm(props: Props) {
  const { filters, periodError, personQuery, personError, personName, categories, outcomes, applications } = props;
  const router = useRouter();
  const [pending, start] = useTransition();
  const [category, setCategory] = useState(filters.category ?? "");
  const from = useRef<HTMLInputElement>(null);
  const to = useRef<HTMLInputElement>(null);
  const person = useRef<HTMLInputElement>(null);
  // The server cannot know the viewer's time zone, so the period is filled in here.
  useEffect(() => {
    if (from.current) from.current.value = filters.from ? localValue(filters.from) : "";
    if (to.current) to.current.value = filters.to ? localValue(filters.to) : "";
    if (periodError) to.current?.focus();
    else if (personError) person.current?.focus();
  }, [filters.from, filters.to, periodError, personError]);

  const types = categories.filter((entry) => !category || entry.value === category);
  const search = Object.fromEntries(Object.entries(filters).filter(([name]) => name !== "cursor"));
  const filtered = Object.keys(search).length > 0 || Boolean(personQuery);
  const chosenApp = filters.clientId;
  const unknownApp = chosenApp && !applications.some((app) => app.id === chosenApp);

  return (
    <form className="filters history-filters" role="search" action="/admin/history" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const text = (name: string) => String(data.get(name) ?? "").trim();
      // A field left as it was keeps the exact time from the address, seconds included.
      const time = (name: "from" | "to") => {
        const value = text(`${name}Local`);
        if (!value) return "";
        return filters[name] && localValue(filters[name]) === value ? filters[name] : new Date(value).toISOString();
      };
      const next = {
        category, type: text("type"), outcome: text("outcome"), clientId: text("clientId"), from: time("from"), to: time("to"),
        ...(text("person") ? { person: text("person") } : { userId: filters.userId ?? "" }),
      };
      start(() => router.push(href(Object.fromEntries(Object.entries(next).filter(([, value]) => value)) as Record<string, string>)));
    }}>
      {/* The error sits outside the label, so that it describes the field instead of renaming it. */}
      <div className="field">
        <label htmlFor="history-person">Pessoa (nome ou e-mail)</label>
        <input id="history-person" ref={person} type="search" name="person" defaultValue={personQuery} maxLength={254}
          aria-invalid={personError ? true : undefined} aria-describedby={personError ? "person-error" : undefined} />
        {personError ? <span id="person-error" data-slot="field-error">{personError}</span> : null}
      </div>
      <MoreFilters active={Object.keys(search).filter((name) => name !== "userId").length} invalid={Boolean(periodError)}>
        <label>Categoria
          <select name="category" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">Todas</option>
            {categories.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </label>
        <label>Evento
          {/* Remounted with the category, so a type from another one cannot stay selected. */}
          <select key={category} name="type" defaultValue={types.some((entry) => entry.types.some((type) => type.value === filters.type)) ? filters.type : ""}>
            <option value="">Todos</option>
            {types.map((entry) => (
              <optgroup key={entry.value} label={entry.label}>
                {entry.types.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label>Resultado
          <select name="outcome" defaultValue={filters.outcome ?? ""}>
            <option value="">Todos</option>
            {outcomes.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}
          </select>
        </label>
        <label>Aplicativo
          <select name="clientId" defaultValue={filters.clientId ?? ""}>
            <option value="">Todos</option>
            {unknownApp ? <option value={chosenApp}>Aplicativo excluído</option> : null}
            {applications.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
          </select>
        </label>
        <label>A partir de
          <input ref={from} type="datetime-local" name="fromLocal" />
        </label>
        <div className="field">
          <label htmlFor="history-to">Antes de</label>
          <input id="history-to" ref={to} type="datetime-local" name="toLocal" aria-invalid={periodError ? true : undefined}
            aria-describedby={periodError ? "period-error" : undefined} />
          {periodError ? <span id="period-error" data-slot="field-error">{periodError}</span> : null}
        </div>
      </MoreFilters>
      <div className="filter-actions">
        <button type="submit" className="button secondary" disabled={pending}>{pending ? "Filtrando…" : "Filtrar"}</button>
        {filtered ? <Link className="text-link" href="/admin/history">Limpar filtros</Link> : null}
        {filters.userId ? (
          <span className="active-filter">
            Pessoa: <strong>{personName ?? "conta excluída ou não encontrada"}</strong>
            <Link className="text-link" href={href(Object.fromEntries(Object.entries(search).filter(([name]) => name !== "userId")) as Record<string, string>)}>
              Remover pessoa
            </Link>
          </span>
        ) : null}
      </div>
    </form>
  );
}
