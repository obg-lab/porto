"use client";

import { type ReactNode, useState } from "react";
import { ChevronIcon } from "./icons";

/**
 * The filters after the search field. On a phone they wait behind a button, so that the list starts on the first
 * screen; from 640 px up they always show. `invalid` starts them open, because one of them has an error to fix.
 */
export function MoreFilters({ active, invalid = false, children }: { active: number; invalid?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(invalid);
  return (
    <>
      <button type="button" className="button secondary more-filters" aria-expanded={open} aria-controls="more-filters"
        onClick={() => setOpen(!open)}>
        {active ? `Mais filtros (${active})` : "Mais filtros"} <ChevronIcon />
      </button>
      <div className="filter-fields" id="more-filters" data-open={open || undefined}>{children}</div>
    </>
  );
}
