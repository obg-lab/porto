import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: ["./src/identity/schema.ts", "./src/identity/federation-schema.ts", "./src/access/schema.ts"],
  out: "./drizzle",
});
