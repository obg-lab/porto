"use client";

import { useSyncExternalStore } from "react";

const format = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const subscribe = () => () => {};

/** The viewer's local time, with the exact UTC time on hover. The server renders UTC. */
export function LocalTime({ value }: { value: string }) {
  const text = useSyncExternalStore(subscribe, () => format.format(new Date(value)), () => `${value.slice(0, 16).replace("T", " ")} UTC`);
  return <time dateTime={value} title={value}>{text}</time>;
}
