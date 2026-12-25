"use client";

// What the pages opened from an emailed link share.
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import styles from "../mfa/_components/mfa.module.css";

// Next keeps the query in its history state too, in the segment key, the segment's address and the search it
// rendered. A "?" only occurs inside the strings of that JSON, so this cuts each of them there.
const withoutQuery = (state: unknown) => JSON.parse(JSON.stringify(state).replace(/\?(?:\\.|[^"\\])*/g, ""));

/**
 * Takes the token out of the address and the history entry once the page has it. What is left is in this
 * page's memory, so reloading or going back needs the link from the email again. `after` is the form's state:
 * Next writes its history state again when an action answers.
 */
export function RemoveTokenFromAddress({ after }: { after: unknown }) {
  const search = useSearchParams().toString();
  useEffect(() => {
    // Later than the other effects: Next starts following `history.replaceState` in one of them.
    const later = setTimeout(() => {
      if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
      // With Next's own marker the call changes only the entry: the router keeps the page it has.
      else if (window.history.state) window.history.replaceState(withoutQuery(window.history.state), "");
    });
    return () => clearTimeout(later);
  }, [search, after]);
  return null;
}

/** The result of the form, which takes its place and the focus. */
export function Outcome({ title, children }: { title: string; children: React.ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <div className={styles.outcome}>
      <div className={styles.success}>
        <h2 ref={heading} tabIndex={-1}><span aria-hidden="true">✓ </span>{title}</h2>
      </div>
      {children}
    </div>
  );
}

/** The same words for a link that is invalid, expired, used or canceled, then what to do on this page. */
export function InvalidLink({ children }: { children: React.ReactNode }) {
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => { message.current?.focus(); }, []);
  return (
    <div className={styles.outcome}>
      <div ref={message} className={styles.notice} role="alert" tabIndex={-1}>
        <p><strong>Este link não vale mais.</strong></p>
        <p>Ele pode ter expirado, já ter sido usado ou ter sido substituído. Abra o link mais recente do seu e-mail.</p>
      </div>
      {children}
    </div>
  );
}
