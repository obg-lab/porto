import type { AdminSession } from "../identity/browser-session";

export type RejectedStatus = Exclude<AdminSession["status"], "ok">;

/** Where to sign in for a rejected session, or null when signing in again would not help. */
export function signInPath(status: RejectedStatus, returnTo: string) {
  if (status === "forbidden") return null;
  const page = status === "mfa_setup" ? "/sso/mfa/setup" : "/sso/sign-in";
  return `${page}?return_to=${encodeURIComponent(returnTo)}`;
}
