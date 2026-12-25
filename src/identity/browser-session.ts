import { and, eq, gt } from "drizzle-orm";
import { log } from "../logging";
import type { Database } from "./database";
import { session as sessions } from "./federation-schema";
import { mfaFactor, user } from "./schema";

/** The panel asks to sign in again after this, although the Porto session lasts longer. */
export const panelSessionMaxAge = 12 * 60 * 60 * 1000;

export type ReadSession = (headers: Headers) => Promise<{ session: { id: string } } | null>;

export type AdminSession =
  | { status: "ok"; actorId: string; group: "owner" | "community_admin"; name: string; email: string }
  | { status: "signed_out" | "expired" | "forbidden" | "mfa_setup" | "mfa_required" };

export function createBrowserSession(db: Database, readSession: ReadSession) {
  /** The signed-in account and its current second factor, read from the database on each call. */
  async function current(headers: Headers) {
    const cookie = await readSession(headers);
    if (!cookie) return undefined;
    return db.select({
      sessionId: sessions.id, signedInAt: sessions.createdAt, mfaVerifiedAt: sessions.mfaVerifiedAt,
      userId: user.id, name: user.name, email: user.email, group: user.group, factorId: mfaFactor.id,
    }).from(sessions)
      .innerJoin(user, eq(user.id, sessions.userId))
      .leftJoin(mfaFactor, eq(mfaFactor.userId, user.id))
      .where(and(eq(sessions.id, cookie.session.id), gt(sessions.expiresAt, new Date())))
      .get();
  }

  const expired = (signedInAt: Date) => Date.now() - signedInAt.getTime() >= panelSessionMaxAge;

  return {
    current,
    expired,

    async adminSession(headers: Headers): Promise<AdminSession> {
      const found = await current(headers);
      const reject = (status: Exclude<AdminSession["status"], "ok">): AdminSession => {
        log("debug", "auth.panel_session_rejected", { reason: status });
        return { status };
      };
      if (!found) return reject("signed_out");
      if (expired(found.signedInAt)) return reject("expired");
      if (found.group !== "owner" && found.group !== "community_admin") return reject("forbidden");
      if (!found.factorId) return reject("mfa_setup");
      if (!found.mfaVerifiedAt) return reject("mfa_required");
      return { status: "ok", actorId: found.userId, group: found.group, name: found.name, email: found.email };
    },
  };
}
