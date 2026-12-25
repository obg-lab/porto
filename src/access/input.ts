import { z } from "zod";
import { validMcpResource } from "../identity/mcp-oauth";

const name = z.string().trim().min(1).max(100);
const id = z.string().min(1).max(128);
const key = z.string().regex(/^[a-z0-9-]{1,64}$/);
const url = z.url().max(2048).refine((value) => {
  if (!URL.canParse(value)) return false;
  const parsed = new URL(value);
  return parsed.protocol === "https:" && !parsed.username && !parsed.password;
});
const audience = z.string().max(2048).refine(validMcpResource);

export const resourceInput = z.discriminatedUnion("type", [
  z.strictObject({ key, name, url: url.optional(), type: z.literal("application") }),
  z.strictObject({ key, name, url: url.optional(), type: z.literal("api"), audience }),
]);
export const resourceEditInput = z.strictObject({ name, url: url.nullable() }).partial()
  .refine((data) => Object.keys(data).length > 0);

export const memberGroupInput = z.strictObject({ name });

export const grantInput = z.strictObject({ resourceId: id, userId: id.optional(), memberGroupId: id.optional() })
  .refine(({ userId, memberGroupId }) => (userId === undefined) !== (memberGroupId === undefined));

export const grantFilter = z.strictObject({ resourceId: id, userId: id, memberGroupId: id }).partial();

export const changeQuery = z.strictObject({ dryRun: z.enum(["true", "false"]).optional() });
