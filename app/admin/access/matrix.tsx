"use client";

// Resources as rows and member groups as columns. Below 640 px it shows one resource at a time.
import Link from "next/link";
import { useState } from "react";
import { membersHref } from "@/src/admin/members";
import type { Matrix } from "@/src/admin/panel";
import { CheckIcon, MinusIcon } from "../_components/icons";
import { ChangeReview } from "../_components/review";
import { useReview } from "../_components/use-review";

export function AccessMatrix({ resources, groups }: Matrix) {
  const { open, start, close } = useReview();
  const [picked, setPicked] = useState<string>();
  const selected = resources.some((resource) => resource.id === picked) ? picked : resources[0]?.id;

  return (
    <>
      <label className="field matrix-pick">Recurso mostrado
        <select value={selected} onChange={(event) => setPicked(event.target.value)}>
          {resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}</option>)}
        </select>
      </label>
      {open ? <ChangeReview key={open.key} change={open.change} title={open.title} onClose={() => close()} /> : null}
      <div className="table-card matrix-scroll" role="region" aria-labelledby="matrix-title" tabIndex={0}
        // A cell partly behind the fixed column is brought fully into view. Not on click: it would move under the pointer.
        onFocus={({ target }) => {
          if (target.matches(".cell:focus-visible")) target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }}>
        <table className="matrix" role="table">
          <caption id="matrix-title" className="sr-only">Recursos por grupo de membros</caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Recurso</th>
              {groups.map((group) => <th role="columnheader" scope="col" key={group.id}>{group.name}</th>)}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {resources.map((resource) => (
              <tr role="row" key={resource.id} data-selected={resource.id === selected || undefined}>
                <th role="rowheader" scope="row">
                  <Link href={`/admin/access/resources/${resource.id}`}>{resource.name}</Link>
                  <span className="muted">{resource.destination ?? "Sem endereço informado"}</span>
                  {resource.manualGrants ? (
                    <Link className="manual" href={membersHref({ directResourceId: resource.id })}>
                      {resource.manualGrants === 1 ? "1 concessão manual" : `${resource.manualGrants} concessões manuais`}
                    </Link>
                  ) : null}
                </th>
                {groups.map((group) => {
                  const grantId = resource.grants[group.id];
                  const state = grantId ? "Incluído" : "Não incluído";
                  return (
                    <td role="cell" key={group.id} data-label={group.name}>
                      <button type="button" className={`cell ${grantId ? "granted" : "blocked"}`}
                        aria-label={`${state}: ${resource.name} no grupo ${group.name}`}
                        onClick={() => grantId
                          ? start({ kind: "revoke", grantId }, `Remover ${resource.name} do grupo ${group.name}`)
                          : start({ kind: "grant", resourceId: resource.id, memberGroupId: group.id }, `Incluir ${resource.name} no grupo ${group.name}`)}>
                        {grantId ? <CheckIcon /> : <MinusIcon />} {state}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
