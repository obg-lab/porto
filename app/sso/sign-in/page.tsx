import type { Metadata } from "next";
import Image from "next/image";
import { getRuntime } from "@/src/identity/runtime";
import { SignInForm } from "./form";
import styles from "./sign-in.module.css";

export const metadata: Metadata = {
  title: "Entre com sua conta | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

function PortalMark() {
  return <span className={styles.portal} aria-hidden="true" />;
}

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") params.append(key, value);
    if (Array.isArray(value)) value.forEach((part) => params.append(key, part));
  }
  const query = params.toString();
  const name = query.length <= 4096 && params.has("sig")
    ? await (await getRuntime()).federation.clientName(params.get("client_id")) : null;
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
      <section className={styles.body}>
        <h1>Entre com sua conta</h1>
        {name ? (
          <>
            <p>Use sua conta do Porto para acessar <strong>{name}</strong>.</p>
            <SignInForm query={query} />
          </>
        ) : <p>Para entrar, abra o aplicativo que você quer acessar e escolha a opção de login com Porto.</p>}
      </section>
      <footer className={styles.footer}><PortalMark /> Identidade protegida pelo Porto</footer>
    </main>
  );
}
