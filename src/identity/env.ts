import { z } from "zod";
import { credentialsInput } from "./input";

function required<T>(variable: string, schema: z.ZodType<T>) {
  const result = schema.safeParse(process.env[variable]);
  if (!result.success) throw new Error(`Missing or invalid ${variable}. See .env.example.`);
  return result.data;
}

export function databaseConfig() {
  const url = required("DATABASE_URL", z.string().regex(/^(file|libsql|https?):.+/));
  const authToken = process.env.DATABASE_AUTH_TOKEN?.trim() || undefined;
  return { url, authToken };
}

export function authConfig() {
  const baseURL = required("BETTER_AUTH_URL", z.url().refine((value) => {
    const origin = new URL(value);
    return ["http:", "https:"].includes(origin.protocol) && origin.origin === value.replace(/\/$/, "");
  }));
  const secret = required("BETTER_AUTH_SECRET", z.string().regex(/^[a-fA-F0-9]{64}$/));
  const ttl = required("ADMIN_JWT_TTL_SECONDS", z.coerce.number().int().min(60).max(3600));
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
