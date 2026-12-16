import { defineConfig } from "drizzle-kit";

// The control database: companies and super admins.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/tenancy/schema.ts",
  out: "./src/db/control-migrations",
  strict: true,
  verbose: false,
});
