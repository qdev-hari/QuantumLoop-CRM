import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) =>
    ["1", "true", "yes", "on"].includes(
      String(v ?? "")
        .trim()
        .toLowerCase(),
    ),
  );

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  APP_URL: z.string().url().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  SESSION_COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? true : ["1", "true", "yes", "on"].includes(v.trim().toLowerCase()))),
  LOGIN_SESSION_DAYS: z.coerce
    .number()
    .int()
    .default(3650)
    .transform((n) => Math.max(1, n)),
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  GOOGLE_REDIRECT_URI: z.string().default(""),
  GOOGLE_BOOTSTRAP_EMAILS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(/[,;]/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  GOOGLE_ALLOWED_DOMAIN: z
    .string()
    .default("")
    .transform((v) => v.trim().toLowerCase().replace(/^@/, "")),
  MANUAL_ADMIN_LOGIN_ENABLED: bool,
  MANUAL_ADMIN_USERNAME: z
    .string()
    .default("")
    .transform((v) => v.trim().toLowerCase()),
  MANUAL_ADMIN_PASSWORD_HASH: z.string().default(""),
  DATA_DIR: z.string().default("./data"),
  PYTHON_BIN: z.string().default(process.platform === "win32" ? "python" : "python3"),
  TRUST_PROXY_HEADERS: bool,
  REALTIME_MAX_SOCKETS: z.coerce.number().int().positive().default(200),
  DEV_LOGIN: bool,
});

export type Env = z.infer<typeof schema>;

function load(): Env {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    console.error(`Configuration is incomplete:\n${lines}\nSee .env.example.`);
    process.exit(1);
  }
  if (parsed.data.NODE_ENV === "production" && parsed.data.DEV_LOGIN) {
    console.error("DEV_LOGIN must not be enabled in production.");
    process.exit(1);
  }
  return parsed.data;
}

export const env = load();
export const isProduction = env.NODE_ENV === "production";
export const googleConfigured = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
