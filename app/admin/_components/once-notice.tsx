"use client";

// The result of an action that ended on another page. The mark leaves the address, so it shows once.
import { useEffect } from "react";

export function OnceNotice({ param, tone = "success", children }: {
  param: string; tone?: "success" | "warning"; children: React.ReactNode;
}) {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(param)) return;
    url.searchParams.delete(param);
    window.history.replaceState(null, "", url);
  }, [param]);
  return <p className={`notice ${tone}`} role={tone === "warning" ? "alert" : "status"}>{children}</p>;
}
