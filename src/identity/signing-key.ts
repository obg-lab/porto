import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, or } from "drizzle-orm";
import type { Jwk } from "better-auth/plugins/jwt";
import type { Database } from "./database";
import { jwks } from "./federation-schema";

/**
 * Better Auth generates a signing key when it finds none, so simultaneous first requests each generate
 * one. Clients that cached the key set would then reject tokens signed with the others. Store only the
 * first key and give it to every caller.
 */
export async function storeSigningKey(db: Database, key: Omit<Jwk, "id">): Promise<Jwk> {
  return db.transaction(async (tx) => {
    const current = await tx.select().from(jwks)
      .where(and(eq(jwks.alg, key.alg!), or(isNull(jwks.expiresAt), gt(jwks.expiresAt, new Date()))))
      .orderBy(desc(jwks.createdAt)).limit(1).get();
    const stored = current ?? (await tx.insert(jwks).values({ ...key, id: randomUUID() }).returning())[0];
    return { ...stored, expiresAt: stored.expiresAt ?? undefined } as Jwk;
  }, { behavior: "immediate" });
}
