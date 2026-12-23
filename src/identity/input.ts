import { z } from "zod";
import { groups } from "./groups";
import { entitlementsScope, loopbackCallback, scopes } from "./federation-auth";
import { mcpScope, validMcpResource } from "./mcp-oauth";

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z.string().min(12).max(128);
const profile = {
  name: z.string().trim().min(1).max(100),
  email,
};
const group = z.enum(groups);
const identifier = z.string().min(1).max(128);

export const loginInput = z.strictObject({ email, password: z.string().min(1).max(128) });
export const credentialsInput = z.strictObject({ ...profile, password });
export const createInput = credentialsInput.extend({ group });
export const editInput = z.strictObject({ ...profile, group }).partial()
  .refine((data) => Object.keys(data).length > 0);

const callback = z.url().max(2048).refine((value) => {
  const url = new URL(value);
  return !value.includes("#") && !url.username && !url.password
    && (url.protocol === "https:" || loopbackCallback(url));
});

export const clientInput = z.strictObject({
  name: z.string().trim().min(1).max(100),
  redirectUris: z.array(callback).min(1).max(10),
  allowedScopes: z.array(z.enum([...scopes, mcpScope])).min(1).max(scopes.length),
  resources: z.array(z.string().max(2048).refine(validMcpResource)).max(1).optional(),
  backchannelLogoutUri: callback.refine((value) => new URL(value).protocol === "https:"),
  postLogoutRedirectUris: z.array(callback).max(10).default([]),
  accessResourceIds: z.array(identifier).max(100).refine((ids) => new Set(ids).size === ids.length).optional(),
}).refine(({ allowedScopes, resources }) => resources?.length
  ? allowedScopes.length === 1 && allowedScopes[0] === mcpScope
  : allowedScopes.includes("openid") && !allowedScopes.includes(mcpScope), { path: ["allowedScopes"] })
  .refine(({ allowedScopes, accessResourceIds }) => !accessResourceIds?.length
    || allowedScopes.includes(entitlementsScope), { path: ["accessResourceIds"] });

// Query parameters of the account list.
export const listUsersInput = z.strictObject({
  q: z.string().trim().max(254).optional(),
  group: group.optional(),
  memberGroupId: identifier.optional(),
  resourceId: identifier.optional(),
  limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100)).optional(),
  cursor: z.string().min(1).max(1024).optional(),
});
