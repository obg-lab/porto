// Server-only wiring between the panel and the application. Every page and action goes through here.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createAdminPanel } from "@/src/admin/panel";
import { signInPath } from "@/src/admin/session";
import { getRuntime } from "@/src/identity/runtime";

/** The current role and second factor, read from the database on each call. */
export async function adminSession() {
  // Read first: it marks the page as rendered per request, so a build never loads the runtime.
  const incoming = await headers();
  return (await getRuntime()).browser.adminSession(incoming);
}

/**
 * The guard each page calls for itself. Sends a missing or stale session to sign in and back here.
 * Returns null for an account that is not an administrator: the page then shows the access message.
 */
export async function requireAdmin(returnTo: string) {
  const session = await adminSession();
  if (session.status === "ok") return session;
  const destination = signInPath(session.status, returnTo);
  if (destination) redirect(destination);
  return null;
}

export async function services() {
  return (await getRuntime()).services;
}

export async function adminPanel() {
  return createAdminPanel({ session: adminSession, services: await services() });
}
