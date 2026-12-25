import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Fragment } from "react";
import { emailConfig } from "@/src/email/config";
import { getRuntime } from "@/src/identity/runtime";
import styles from "./account.module.css";
import { Account } from "./_components/account";

export const metadata: Metadata = {
  title: "Minha conta | Porto",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function AccountPage() {
  const incoming = await headers();
  const { accounts, mfa } = await getRuntime();
  const [profile, factor] = await Promise.all([accounts.profile(incoming), mfa.status(incoming)]);
  // Changes here need a recent sign-in, so an older session signs in again first.
  if (profile.status !== "ok" || factor.status !== "ok") redirect("/sso/sign-in?return_to=%2Faccount");
  return (
    <main className={styles.page}>
      {/* The keyed Fragment keeps React hydrating content that arrives late: see app/admin/_components/shell.tsx. */}
      <Fragment key="late">
        <Account
          community={process.env.PORTO_COMMUNITY_NAME?.trim() || "Porto"}
          profile={{ name: profile.name, email: profile.email, emailVerified: profile.emailVerified }}
          factor={{
            enabled: factor.enabled, recoveryCodesLeft: factor.recoveryCodesLeft, removable: factor.group === "member",
          }}
          administrator={factor.group !== "member"}
          emailAvailable={Boolean(emailConfig().provider)}
        />
      </Fragment>
    </main>
  );
}
