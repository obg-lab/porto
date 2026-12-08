import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: ["./src/identity/schema.ts", "./src/identity/federation-schema.ts"],
  out: "./drizzle",
});
