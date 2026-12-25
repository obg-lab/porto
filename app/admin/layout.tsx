import type { Metadata } from "next";
import { Fragment } from "react";
import { Inter, Manrope } from "next/font/google";
import { communityName, navigation } from "@/src/admin/navigation";
import { Shell } from "./_components/shell";
import { adminSession } from "./_server";
import "./admin.css";

const heading = Manrope({ variable: "--font-heading", subsets: ["latin"] });
const body = Inter({ variable: "--font-body", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { template: "%s | Administração | Porto", default: "Administração | Porto" },
  robots: { index: false, follow: false },
};

export default async function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Chrome only. Each page checks the session again: a layout is not an authorization check.
  const session = await adminSession();
  return (
    <div className={`admin ${heading.variable} ${body.variable}`}>
      {/* The key matters: see the shell. */}
      <Fragment key="late">{session.status === "ok" ? (
        <Shell community={communityName()} items={navigation()} person={session.name}
          role={session.group === "owner" ? "Proprietário" : "Administrador da comunidade"}>
          {children}
        </Shell>
      ) : children}</Fragment>
    </div>
  );
}
