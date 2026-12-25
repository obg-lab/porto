// Spec 005 invitations. Who may invite and see whom follows Spec 001.
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, lt, lte, ne, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { decodeCursor, encodeCursor } from "../cursor";
import type { EmailOptions } from "../email";
import type { Database, WriteTransaction } from "../identity/database";
import type { Group } from "../identity/groups";
import { hashPassword } from "../identity/password";
import { authEvents, invitation, user } from "../identity/schema";
import { actorGroup, IdentityError, insertUser } from "../identity/service";
import { log, withSensitiveValues } from "../logging";
import { recordAccountEvent } from "./events";
import { acceptInput, invalidFields } from "./input";
import { consumeLink, dropLinks, findLink, issueLink, linkLifetime } from "./links";
import { takeSlot } from "./limits";
import { sendLink } from "./mail";
import { invitationStatus, type InvitationStatus } from "./status";

type Row = typeof invitation.$inferSelect;
type Reader = Database | WriteTransaction;
const cursorValue = z.tuple([z.int(), z.string()]);

const view = (row: Row) => ({
  id: row.id, email: row.email, group: row.group, status: invitationStatus(row), delivery: row.delivery,
  createdAt: row.createdAt.toISOString(), expiresAt: row.expiresAt.toISOString(),
});
export type Invitation = ReturnType<typeof view>;

export type OpenInvitation = { status: "ok"; email: string; community: string } | { status: "invalid" };
export type AcceptInvitation =
  | { status: "ok"; email: string }
  | { status: "invalid" }
  | { status: "invalid_input"; fields: ("name" | "password")[] };

const notFound = () => new IdentityError(404, "invitation_not_found", "Invitation not found.");
const closed = () => new IdentityError(409, "invitation_closed", "The invitation was already accepted or canceled.");

const pendingFor = (email: string, now: Date) => and(eq(invitation.email, email),
  isNull(invitation.acceptedAt), isNull(invitation.canceledAt), gt(invitation.expiresAt, now));

const withStatus = (status: InvitationStatus, now: Date): SQL => ({
  accepted: isNotNull(invitation.acceptedAt),
  canceled: isNotNull(invitation.canceledAt),
  expired: and(isNull(invitation.acceptedAt), isNull(invitation.canceledAt), lte(invitation.expiresAt, now))!,
  pending: and(isNull(invitation.acceptedAt), isNull(invitation.canceledAt), gt(invitation.expiresAt, now))!,
})[status];

/** Deletes invitations accepted, canceled or expired before the period, with any link left, and returns how many. */
export async function purgeInvitations(db: Database, days: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const deleted = await db.delete(invitation).where(or(
    lt(invitation.acceptedAt, cutoff),
    lt(invitation.canceledAt, cutoff),
    and(isNull(invitation.acceptedAt), isNull(invitation.canceledAt), lt(invitation.expiresAt, cutoff)),
  )).returning({ id: invitation.id });
  return deleted.length;
}

const canGrant = (actor: Group, group: Group) => actor === "owner" || (actor === "community_admin" && group !== "owner");

export function createInvitations(db: Database, options: { email?: EmailOptions } = {}) {
  async function emailTaken(reader: Reader, email: string) {
    return Boolean(await reader.select({ id: user.id }).from(user).where(eq(user.email, email)).get());
  }

  // Checks what makes a new link possible and takes one of the installation's sends.
  async function ensureSendable(tx: WriteTransaction, email: string, exceptId?: string) {
    if (await emailTaken(tx, email)) throw new IdentityError(409, "email_in_use", "Email is already in use.");
    if (await tx.select({ id: invitation.id }).from(invitation)
      .where(and(pendingFor(email, new Date()), exceptId ? ne(invitation.id, exceptId) : undefined)).get()) {
      throw new IdentityError(409, "invitation_pending", "This email already has a pending invitation.");
    }
    const wait = await takeSlot(tx, "invitation_email", "installation");
    if (wait !== undefined) {
      throw new IdentityError(429, "invitation_limit", "Too many invitation emails. Try again later.",
        { "Retry-After": String(wait) });
    }
  }

  // The invitation as the actor may see it.
  async function visible(tx: WriteTransaction, actorId: string, id: string) {
    const actor = await actorGroup(tx, actorId);
    const row = await tx.select().from(invitation).where(eq(invitation.id, id)).get();
    if (!row || !canGrant(actor, row.group)) throw notFound();
    return row;
  }

  // Issues the link and records the attempt; the caller sends it after the commit.
  async function prepare(tx: WriteTransaction, row: Pick<Row, "id" | "group" | "deliveryId" | "createdAt">,
    actorId: string, now: number) {
    const link = await issueLink(tx, "invitation", { invitationId: row.id }, { id: row.deliveryId }, now);
    const eventId = await recordAccountEvent(tx, "invitation_sent", {
      actorId, source: "admin_api", outcome: "pending", details: { invitationId: row.id, group: row.group },
    });
    return { link, eventId };
  }

  async function deliver(row: Row, { link, eventId }: Awaited<ReturnType<typeof prepare>>) {
    const delivery = await withSensitiveValues([link.token], () => sendLink("invitation", row.email, link, options.email));
    await db.update(authEvents).set({ outcome: delivery === "sent" ? "success" : "failure" })
      .where(eq(authEvents.id, eventId));
    // A later send has its own result.
    await db.update(invitation).set({ delivery })
      .where(and(eq(invitation.id, row.id), eq(invitation.deliveryId, link.id)));
    return view({ ...row, delivery });
  }

  // The invitation behind a link, only if accepting it would work now.
  async function usable(reader: Reader, token: string) {
    const link = await findLink(reader, "invitation", token);
    if (!link?.invitationId) return undefined;
    const row = await reader.select().from(invitation).where(eq(invitation.id, link.invitationId)).get();
    if (!row || invitationStatus(row) !== "pending" || await emailTaken(reader, row.email)) return undefined;
    if (row.group !== "member") {
      const inviter = await reader.select({ group: user.group }).from(user).where(eq(user.id, row.inviterId)).get();
      if (!inviter || !canGrant(inviter.group, row.group)) return undefined;
    }
    return row;
  }

  return {
    async list(actorId: string, filters: { status?: InvitationStatus; limit?: number; cursor?: string } = {}) {
      const actor = await actorGroup(db, actorId);
      const { status, limit = 50, cursor } = filters;
      let after: SQL | undefined;
      if (cursor !== undefined) {
        let value: z.infer<typeof cursorValue>;
        try {
          value = cursorValue.parse(decodeCursor(cursor));
        } catch {
          throw new IdentityError(400, "invalid_input", "Invalid cursor.");
        }
        const [time, id] = [new Date(value[0]), value[1]];
        after = or(lt(invitation.createdAt, time), and(eq(invitation.createdAt, time), lt(invitation.id, id)));
      }
      const rows = await db.select().from(invitation).where(and(
        actor === "owner" ? undefined : ne(invitation.group, "owner"),
        status ? withStatus(status, new Date()) : undefined,
        after,
      )).orderBy(desc(invitation.createdAt), desc(invitation.id)).limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        invitations: page.map(view),
        nextCursor: last && rows.length > limit ? encodeCursor([last.createdAt.getTime(), last.id]) : null,
      };
    },

    async create(actorId: string, input: { email: string; group: Group }) {
      const { row, prepared } = await db.transaction(async (tx) => {
        const actor = await actorGroup(tx, actorId);
        if (!canGrant(actor, input.group)) throw new IdentityError(403, "forbidden", "Operation not allowed.");
        await ensureSendable(tx, input.email);
        const now = Date.now();
        const row: Row = {
          id: randomUUID(), email: input.email, group: input.group, inviterId: actorId, deliveryId: randomUUID(),
          delivery: "failed", createdAt: new Date(now), expiresAt: new Date(now + linkLifetime.invitation),
          acceptedAt: null, canceledAt: null,
        };
        await tx.insert(invitation).values(row);
        return { row, prepared: await prepare(tx, row, actorId, now) };
      }, { behavior: "immediate" });
      log("info", "accounts.invitation_created", { group: row.group });
      return deliver(row, prepared);
    },

    /** A new link and another 7 days. Whoever sends it is the inviter from now on. */
    async resend(actorId: string, id: string) {
      const { row, prepared } = await db.transaction(async (tx) => {
        const current = await visible(tx, actorId, id);
        if (current.acceptedAt || current.canceledAt) throw closed();
        await ensureSendable(tx, current.email, id);
        const now = Date.now();
        const changes = {
          inviterId: actorId, deliveryId: randomUUID(), delivery: "failed" as const,
          expiresAt: new Date(now + linkLifetime.invitation),
        };
        const row = { ...current, ...changes };
        await tx.update(invitation).set(changes).where(eq(invitation.id, id));
        return { row, prepared: await prepare(tx, row, actorId, now) };
      }, { behavior: "immediate" });
      return deliver(row, prepared);
    },

    /** Canceling a canceled invitation changes nothing. */
    async cancel(actorId: string, id: string) {
      await db.transaction(async (tx) => {
        const current = await visible(tx, actorId, id);
        if (current.acceptedAt) throw closed();
        if (current.canceledAt) return;
        await tx.update(invitation).set({ canceledAt: new Date() }).where(eq(invitation.id, id));
        await dropLinks(tx, { invitationId: id });
        await recordAccountEvent(tx, "invitation_canceled",
          { actorId, source: "admin_api", details: { invitationId: id, group: current.group } });
      }, { behavior: "immediate" });
    },

    /** For the page the link opens. It changes nothing. */
    async open(token: string): Promise<OpenInvitation> {
      const row = await usable(db, token);
      return row ? { status: "ok", email: row.email, community: process.env.PORTO_COMMUNITY_NAME?.trim() || "Porto" }
        : { status: "invalid" };
    },

    /** Creates the account with no grants. It does not sign the person in. */
    async accept(token: string, input: { name: string; password: string }): Promise<AcceptInvitation> {
      return withSensitiveValues([token, input.password], async (): Promise<AcceptInvitation> => {
        if (!(await usable(db, token))) return { status: "invalid" };
        const parsed = acceptInput.safeParse(input);
        if (!parsed.success) return { status: "invalid_input", fields: invalidFields(parsed.error) };
        const hash = await hashPassword(parsed.data.password);
        return db.transaction(async (tx): Promise<AcceptInvitation> => {
          const row = await usable(tx, token);
          if (!row || !(await consumeLink(tx, "invitation", token))) return { status: "invalid" };
          const account = await insertUser(tx, { name: parsed.data.name, email: row.email }, row.group, hash, true);
          await tx.update(invitation).set({ acceptedAt: new Date() }).where(eq(invitation.id, row.id));
          await recordAccountEvent(tx, "invitation_accepted",
            { accountId: account.id, details: { invitationId: row.id, group: row.group } });
          return { status: "ok", email: row.email };
        }, { behavior: "immediate" });
      });
    },
  };
}
