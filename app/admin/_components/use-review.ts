"use client";

import { useRef, useState } from "react";
import type { AccessChange } from "@/src/admin/panel";

/** One review at a time in a section. Closing it returns focus to the control that opened it. */
export function useReview() {
  const [open, setOpen] = useState<{ change: AccessChange; title: string; key: number }>();
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const start = (change: AccessChange, title: string) => {
    opener.current = document.activeElement as HTMLElement | null;
    setOpen((current) => ({ change, title, key: (current?.key ?? 0) + 1 }));
  };
  // `target` overrides where focus goes, for a control that goes away once the change is saved.
  const close = (target?: HTMLElement | null) => {
    setOpen(undefined);
    requestAnimationFrame(() => (target ?? (opener.current?.isConnected ? opener.current : heading.current))?.focus());
  };
  return { open, start, close, heading };
}
