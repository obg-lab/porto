import { oauthProvider } from "@better-auth/oauth-provider";
import { createHash } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { jwt } from "better-auth/plugins";
import { entitledResourceKeys, isEntitledToAudience } from "../access/entitlements";
import { betterAuthLogger } from "../logging";
import type { Database } from "./database";
import * as schema from "./schema";
import * as federationSchema from "./federation-schema";
import { constantTimeEqual, hashPassword, verifyPassword } from "./password";
import type { AuthConfig } from "./service";
import { mcpScope, type McpOAuth } from "./mcp-oauth";
import { storeSigningKey } from "./signing-key";
import { createFactors } from "../mfa/factors";
import { secondFactorSignIn } from "../mfa/sign-in-plugin";

export const entitlementsScope = "entitlements";
export const scopes = ["openid", "profile", "email", entitlementsScope] as const;
export const hashClientSecret = (secret: string) => createHash("sha256").update(secret).digest("base64url");
export const loopbackCallback = (url: URL) => process.env.NODE_ENV !== "production"
  && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

// Calculated on each call. Without a client reference the account gets no keys.
async function entitlementClaim(db: Database, userId: string, clientId: unknown) {
  return { entitlements: typeof clientId === "string" ? await entitledResourceKeys(db, userId, clientId) : [] };
}

export function federationAuth(db: Database, config: AuthConfig & { mcp?: McpOAuth }, databaseHooks?: BetterAuthOptions["databaseHooks"]) {
  const factors = createFactors(db, config.secret);
  const mcp = config.mcp;
  return betterAuth({
    baseURL: config.baseURL,
    basePath: "/oauth",
    secret: config.secret,
    logger: betterAuthLogger,
    database: drizzleAdapter(db, { provider: "sqlite", schema: { ...schema, ...federationSchema } }),
    databaseHooks,
    emailAndPassword: {
      enabled: true, disableSignUp: true, minPasswordLength: 12,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    session: { disableSessionRefresh: true },
    disabledPaths: ["/token"],
    plugins: [
      secondFactorSignIn(factors),
      jwt({
        jwks: { jwksPath: "/jwks", keyPairConfig: { alg: "RS256" } }, jwt: { issuer: config.baseURL }, disableSettingJwtHeader: true,
        adapter: { createJwk: (key) => storeSigningKey(db, key) },
      }),
      oauthProvider({
        loginPage: "/sso/sign-in",
        consentPage: "/sso/consent",
        scopes: mcp ? [...scopes, mcpScope] : [...scopes],
        enforcePerClientResources: true,
        resources: mcp ? [{
          identifier: mcp.resource, name: "MCP", allowedScopes: [mcpScope], accessTokenTtl: 300, signingAlgorithm: "RS256",
        }] : [],
        async customIdTokenClaims({ user, scopes, metadata }) {
          return scopes.includes(entitlementsScope) ? entitlementClaim(db, user.id, metadata?.clientId) : {};
        },
        async customUserInfoClaims({ user, scopes, jwt }) {
          return scopes.includes(entitlementsScope) ? entitlementClaim(db, user.id, jwt.client_id ?? jwt.azp) : {};
        },
        async customAccessTokenClaims({ user, resources, scopes }) {
          if ((resources?.length || scopes.includes(mcpScope))
            && (!mcp || resources?.length !== 1 || resources[0] !== mcp.resource
              || scopes.length !== 1 || scopes[0] !== mcpScope || !user || !(await isEntitledToAudience(db, user.id, mcp.resource)))) {
            throw new APIError("BAD_REQUEST", { error: "access_denied" });
          }
          return {};
        },
        grantTypes: ["authorization_code"],
        allowInsecureRedirectUri: loopbackCallback,
        storeClientSecret: {
          hash: hashClientSecret,
          verify(secret, hash) {
            return constantTimeEqual(
              new TextEncoder().encode(hashClientSecret(secret)),
              new TextEncoder().encode(hash),
            );
          },
        },
        silenceWarnings: { oauthAuthServerConfig: true, openidConfig: true },
      }),
    ],
  });
}
