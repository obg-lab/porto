"use client";

// "Show local time and the exact UTC time on request" (Spec 008): one switch for the whole table.
import { Toggle } from "@ui-sdk/react/toggle";
import { useState } from "react";

export function UtcSwitch({ children }: { children: React.ReactNode }) {
  const [utc, setUtc] = useState(false);
  return (
    <div className="utc-scope" data-utc={utc || undefined}>
      <Toggle className="button secondary small" pressed={utc} onPressedChange={setUtc}>
        Mostrar horário UTC exato
      </Toggle>
      {children}
    </div>
  );
}
