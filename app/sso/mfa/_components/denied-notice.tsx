import styles from "./mfa.module.css";

/** The session ended or lost its rights while the page was open. */
export function DeniedNotice({ href }: { href: string }) {
  return (
    <div className={styles.stack} role="alert">
      <p>Sua sessão não vale mais para esta ação. Entre novamente para continuar.</p>
      <a className={styles.primary} href={href}>Entrar novamente</a>
    </div>
  );
}
