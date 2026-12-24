import { z } from "zod";
import { authEvents } from "../identity/schema";

export type EventType = typeof authEvents.$inferSelect["type"];
export const categories = ["authentication", "access", "account", "client", "mfa"] as const;
type Category = typeof categories[number];

// Spec 007: the category is derived from the type. A type missing here fails tsc.
const categoryByType: Record<EventType, Category> = {
  porto_sign_in: "authentication",
  federated_sign_in: "authentication",
  admin_sign_in: "authentication",
  porto_sign_out: "authentication",
  client_sign_out: "authentication",
  access_granted: "access",
  access_revoked: "access",
  member_group_joined: "access",
  member_group_left: "access",
  client_registered: "client",
  client_updated: "client",
  client_disabled: "client",
  client_enabled: "client",
  client_secret_replaced: "client",
  client_deleted: "client",
};

export const categoryOf = (type: EventType) => categoryByType[type];
export const typesIn = (category: Category) =>
  authEvents.type.enumValues.filter((type) => categoryOf(type) === category);

const identifier = z.string().min(1).max(128);
const time = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

// Query parameters of the history.
export const historyFilter = z.strictObject({
  category: z.enum(categories),
  type: z.enum(authEvents.type.enumValues),
  outcome: z.enum(authEvents.outcome.enumValues),
  userId: identifier,
  clientId: identifier,
  from: time,
  to: time,
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100)),
  cursor: z.string().min(1).max(1024),
}).partial().refine(({ category, type }) => !category || !type || categoryOf(type) === category, { path: ["type"] });

// The time and public ID of the last event of a page.
const cursorValue = z.tuple([z.int(), z.string().regex(/^[\w-]{43}$/)]);

export const encodeCursor = ({ occurredAt, id }: { occurredAt: Date; id: string }) =>
  Buffer.from(JSON.stringify([occurredAt.getTime(), id])).toString("base64url");

export function decodeCursor(cursor: string) {
  try {
    return cursorValue.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
  } catch {
    return undefined;
  }
}
