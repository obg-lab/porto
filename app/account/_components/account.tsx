"use client";

import styles from "../account.module.css";
import ui from "../../sso/mfa/_components/mfa.module.css";
import { signOut } from "../actions";
import { Password } from "./password";
import { SecondFactor } from "./second-factor";
import { Verification } from "./verification";

export function Account({ community, profile, factor, administrator, emailAvailable }: {
  community: string;
  profile: { name: string; email: string; emailVerified: boolean };
  factor: { enabled: boolean; recoveryCodesLeft: number; removable: boolean };
  administrator: boolean;
  emailAvailable: boolean;
}) {
  return (
    <>
      <header className={styles.header}>
        <span className={styles.portal} aria-hidden="true" />
        <p>{community}</p>
      </header>
      <div className={styles.body}>
        <h1>Minha conta</h1>
        <section className={ui.card} aria-labelledby="dados-titulo">
          <h2 id="dados-titulo">Dados pessoais</h2>
          <dl className={styles.data}>
            <dt>Nome</dt>
            <dd>{profile.name}</dd>
            <dt>E-mail</dt>
            <dd>{profile.email}</dd>
          </dl>
          <p className={ui.hint}>Para mudar seu nome ou e-mail, fale com a administração da comunidade.</p>
        </section>
        <Verification email={profile.email} verified={profile.emailVerified} emailAvailable={emailAvailable} />
        <Password email={profile.email} />
        <SecondFactor {...factor} />
        <div className={ui.row}>
          <form action={signOut}>
            <button type="submit" className={ui.secondary}>Sair</button>
          </form>
          {administrator ? <a className={ui.textLink} href="/admin">Administrar a comunidade</a> : null}
        </div>
      </div>
    </>
  );
}
