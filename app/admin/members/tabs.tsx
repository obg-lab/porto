import Link from "next/link";

export function MemberTabs({ current }: { current: "accounts" | "invitations" }) {
  return (
    <nav className="tabs" aria-label="Seções de Membros">
      <ul>
        <li><Link href="/admin/members" aria-current={current === "accounts" ? "page" : undefined}>Contas</Link></li>
        <li><Link href="/admin/members/invitations" aria-current={current === "invitations" ? "page" : undefined}>Convites</Link></li>
      </ul>
    </nav>
  );
}
