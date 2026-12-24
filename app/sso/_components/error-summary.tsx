"use client";

// What needs fixing, focused on each answer that has errors, with a link to each field.
import { useEffect, useRef } from "react";
import styles from "../mfa/_components/mfa.module.css";

export type Problem = { field?: string; message: string };

/** `attempt` changes on each answer from the server, so the same errors take focus again. */
export function ErrorSummary({ problems, attempt }: { problems: Problem[]; attempt: unknown }) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => { summary.current?.focus(); }, [attempt]);
  if (!problems.length) return null;
  return (
    <div ref={summary} className={styles.summary} role="alert" tabIndex={-1}>
      <ul>
        {problems.map(({ field, message }) => (
          <li key={field ?? message}>
            {field ? (
              <a href={`#campo-${field}`} onClick={(event) => {
                event.preventDefault();
                document.getElementById(`campo-${field}`)?.focus();
              }}>{message}</a>
            ) : message}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The problems of a form's state: by field, or one sentence about the whole form. */
export function problemsOf(state: { status: string; errors?: Partial<Record<string, string>>; message?: string }): Problem[] {
  if (state.errors) return Object.entries(state.errors).map(([field, message]) => ({ field, message: message! }));
  return state.message ? [{ message: state.message }] : [];
}
