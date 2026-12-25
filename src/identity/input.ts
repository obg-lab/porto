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
// The administrative API also takes the second factor, one kind at a time.
const factor = z.string().min(1).max(32).optional();
export const adminLoginInput = loginInput.extend({ totp: factor, recoveryCode: factor })
  .refine(({ totp, recoveryCode }) => totp === undefined || recoveryCode === undefined, { path: ["recoveryCode"] });
export const credentialsInput = z.strictObject({ ...profile, password });
export const createInput = credentialsInput.extend({ group });
export const editInput = z.strictObject({ ...profile, group }).partial()
  .refine((data) => Object.keys(data).length > 0);

// Refinements also run on a value that already failed an earlier check, so parse it safely.
const callback = z.url().max(2048).refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !value.includes("#") && !url.username && !url.password
    && (url.protocol === "https:" || loopbackCallback(url));
});

// The fields a client keeps for life. Registration and editing validate them the same way.
const clientFields = {
  name: z.string().trim().min(1).max(100),
  redirectUris: z.array(callback).min(1).max(10),
  allowedScopes: z.array(z.enum([...scopes, mcpScope])).min(1).max(scopes.length),
  backchannelLogoutUri: callback.refine((value) => URL.canParse(value) && new URL(value).protocol === "https:"),
  postLogoutRedirectUris: z.array(callback).max(10),
  accessResourceIds: z.array(identifier).max(100).refine((ids) => new Set(ids).size === ids.length),
};

const scopesFitKind = (mcp: boolean, allowedScopes: string[]) => mcp
  ? allowedScopes.length === 1 && allowedScopes[0] === mcpScope
  : allowedScopes.includes("openid") && !allowedScopes.includes(mcpScope);
const resourcesFitScopes = (allowedScopes: string[], accessResourceIds: string[] = []) =>
  !accessResourceIds.length || allowedScopes.includes(entitlementsScope);

/** An MCP client has only `mcp:tools`; a sign-in client needs `openid` and, for access resources, `entitlements`. */
export const validClientScopes = (mcp: boolean, allowedScopes: string[], accessResourceIds: string[]) =>
  scopesFitKind(mcp, allowedScopes) && resourcesFitScopes(allowedScopes, accessResourceIds);

export const clientInput = z.strictObject({
  ...clientFields,
  resources: z.array(z.string().max(2048).refine(validMcpResource)).max(1).optional(),
  postLogoutRedirectUris: clientFields.postLogoutRedirectUris.default([]),
  accessResourceIds: clientFields.accessResourceIds.optional(),
}).refine(({ allowedScopes, resources }) => scopesFitKind(Boolean(resources?.length), allowedScopes), { path: ["allowedScopes"] })
  .refine(({ allowedScopes, accessResourceIds }) => resourcesFitScopes(allowedScopes, accessResourceIds), { path: ["accessResourceIds"] });

// The kind rules depend on the stored client, so the edit checks them against the result.
export const clientEditInput = z.strictObject({ ...clientFields, enabled: z.boolean() }).partial()
  .refine((data) => Object.keys(data).length > 0);

const pageLimit = z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100));
const pageCursor = z.string().min(1).max(1024);

export const listClientsInput = z.strictObject({ limit: pageLimit.optional(), cursor: pageCursor.optional() });

// Query parameters of the account list.
export const listUsersInput = z.strictObject({
  q: z.string().trim().max(254).optional(),
  group: group.optional(),
  memberGroupId: identifier.optional(),
  resourceId: identifier.optional(),
  limit: pageLimit.optional(),
  cursor: pageCursor.optional(),
});
