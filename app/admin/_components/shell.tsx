"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment, useState } from "react";
import { signOut } from "../actions";
import { AccessIcon, AppsIcon, HistoryIcon, MembersIcon, MenuIcon, OverviewIcon } from "./icons";

type Item = { href: string; label: string };
const icons: Record<string, () => React.ReactNode> = { "/admin": OverviewIcon, "/admin/members": MembersIcon, "/admin/access": AccessIcon, "/admin/apps": AppsIcon, "/admin/history": HistoryIcon };

export function PortalMark() {
  return <span className="portal" aria-hidden="true" />;
}

export function SignOutButton({ className = "button secondary" }: { className?: string }) {
  return (
    <form action={signOut}>
      <button type="submit" className={className}>Sair</button>
    </form>
  );
}

export function Shell({ community, items, person, role, children }: {
  community: string; items: Item[]; person: string; role: string; children: React.ReactNode;
}) {
  const pathname = usePathname();
  // The menu belongs to the page it was opened on, so navigating closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const active = (href: string) => href === "/admin" ? pathname === href : pathname.startsWith(href);
  const current = items.find((item) => active(item.href));

  return (
    <div className="shell">
      <a className="skip" href="#conteudo">Ir para o conteúdo</a>
      <aside className="sidebar" aria-label="Menu do Porto" data-open={open || undefined}
        onKeyDown={(event) => { if (event.key === "Escape") setOpenOn(null); }}>
        <div className="sidebar-head">
          <span className="brand"><PortalMark /> Porto</span>
          <button type="button" className="menu-button" aria-expanded={open} aria-controls="menu"
            onClick={() => setOpenOn(open ? null : pathname)}>
            <MenuIcon /> Menu
          </button>
        </div>
        <div className="sidebar-body" id="menu">
          <p className="community">{community}</p>
          <nav aria-label="Administração">
            <ul>
              {items.map(({ href, label }) => {
                const Icon = icons[href];
                return (
                  <li key={href}>
                    <Link href={href} aria-current={active(href) ? "page" : undefined} onClick={() => setOpenOn(null)}>
                      {Icon ? <Icon /> : null} {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="account">
            <p><strong>{person}</strong><span>{role}</span></p>
            <Link className="button on-dark" href="/account" onClick={() => setOpenOn(null)}>Abrir área do membro</Link>
            <Link className="button on-dark" href="/admin/security" aria-current={active("/admin/security") ? "page" : undefined}
              onClick={() => setOpenOn(null)}>Segurança da conta</Link>
            <SignOutButton className="button on-dark" />
          </div>
        </div>
      </aside>
      <div className="content">
        <header className="topbar">{community}{current ? <> <span aria-hidden="true">/</span> {current.label}</> : null}</header>
        {/* The keyed Fragment is not redundant. When content that is still arriving is the direct child of an
            element, React 19.2 retries the element without going back to its HTML and renders the whole page
            again (error 418); under a function component it gives fields other IDs. It retries a Fragment right. */}
        <main id="conteudo" tabIndex={-1}><Fragment key="late">{children}</Fragment></main>
      </div>
    </div>
  );
}
