// The frame of every Porto-hosted sign-in screen.
import Image from "next/image";
import { Fragment } from "react";
import styles from "../sign-in/sign-in.module.css";

function PortalMark() {
  return <span className={styles.portal} aria-hidden="true" />;
}

export function SsoShell({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.shell} lang="pt-BR">
      <header className={styles.brand}>
        <div className={styles.ornament} aria-hidden="true">
          <Image unoptimized alt="" src="/sso/architectural-contours.svg" width={99.015} height={125.358} className={styles.contours} />
          <Image unoptimized alt="" src="/sso/orbital-curves.svg" width={139.443} height={110.664} className={styles.orbits} />
          <Image unoptimized alt="" src="/sso/sun.svg" width={9.225} height={9.225} className={styles.sun} />
        </div>
        <PortalMark />
        <p className={styles.brandName}>Porto</p>
        <p>Uma conta para acessar seus espaços.</p>
      </header>
      {/* The keyed Fragment keeps React hydrating content that arrives late: see app/admin/_components/shell.tsx. */}
      <section className={styles.body}><Fragment key="late">{children}</Fragment></section>
      <footer className={styles.footer}><PortalMark /> Identidade protegida pelo Porto</footer>
    </main>
  );
}
