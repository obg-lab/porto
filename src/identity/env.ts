import { z } from "zod";
import { log } from "../logging";
import { credentialsInput } from "./input";
import { validMcpResource } from "./mcp-oauth";

function required<T>(variable: `PORTO_${string}`, schema: z.ZodType<T>) {
  const result = schema.safeParse(process.env[variable]);
  if (!result.success) throw new Error(`Missing or invalid ${variable}. See .env.example.`);
  return result.data;
}

export function databaseConfig() {
  const url = required("PORTO_DATABASE_URL", z.string().trim().regex(/^(file|libsql|https?):.+/));
  const authToken = process.env.PORTO_DATABASE_AUTH_TOKEN?.trim() || undefined;
  return { url, authToken };
}

export function authConfig() {
  const baseURL = required("PORTO_BETTER_AUTH_URL", z.url().refine((value) => {
    const origin = new URL(value);
    return ["http:", "https:"].includes(origin.protocol) && origin.origin === value.replace(/\/$/, "");
  }));
  const secret = required("PORTO_BETTER_AUTH_SECRET", z.string().regex(/^[a-fA-F0-9]{64}$/));
  const ttl = required("PORTO_ADMIN_JWT_TTL_SECONDS", z.coerce.number().int().min(60).max(3600));
  return { baseURL: new URL(baseURL).origin, secret, ttl };
}

export function seedCredentials() {
  const { name, email, password } = credentialsInput.shape;
  return {
    name: required("PORTO_OWNER_NAME", name),
    email: required("PORTO_OWNER_EMAIL", email),
    password: required("PORTO_OWNER_PASSWORD", password.refine((value) => value !== "replace-with-a-unique-password")),
  };
}

export function historyRetentionDays() {
  const value = process.env.PORTO_HISTORY_RETENTION_DAYS?.trim() || "180";
  const days = Number(value);
  if (!/^\d+$/.test(value) || days < 30 || days > 730) {
    throw new Error("Missing or invalid PORTO_HISTORY_RETENTION_DAYS. Use a whole number of days from 30 to 730.");
  }
  return days;
}

export function logoutUrls() {
  return (process.env.PORTO_OIDC_BACKCHANNEL_LOGOUT_URLS ?? "").split(",").map((url) => url.trim()).filter(Boolean);
}

export function mcpOAuthConfig() {
  // Grants replaced this list; warn operators who still set it.
  if (process.env.PORTO_OAUTH_MCP_ACCOUNT_IDS !== undefined) {
    log("warn", "config.ignored_variable", { variable: "PORTO_OAUTH_MCP_ACCOUNT_IDS", replacement: "access grants" });
  }
  const resource = process.env.PORTO_OAUTH_MCP_RESOURCE_URL?.trim();
  if (!resource) return undefined;
  if (!validMcpResource(resource)) throw new Error("Invalid PORTO_OAUTH_MCP_RESOURCE_URL. See .env.example.");
  return { resource };
}
