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

const name = (label: string, pattern: RegExp, fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((v) => v.trim() || fallback)
    .refine((v) => pattern.test(v), `${label} is not valid`);

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  // Empty: 127.0.0.1 in production, so only Nginx on the same machine can reach the app.
  LISTEN_HOST: z
    .string()
    .default("")
    .transform((v) => v.trim()),
  APP_URL: z.string().url().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  // The list of companies and super admins. Empty: next to DATABASE_URL, named <database>_control.
  CONTROL_DB_NAME: z.string().default(""),
  // Companies live at <name>.PLATFORM_DOMAIN and super admins at admin.PLATFORM_DOMAIN.
  // Empty: the host in APP_URL.
  PLATFORM_DOMAIN: z
    .string()
    .default("")
    .transform((v) => v.trim().toLowerCase()),
  // The company the app ran for before it had companies: the one in DATABASE_URL, at APP_URL.
  PRIMARY_COMPANY_NAME: name("PRIMARY_COMPANY_NAME", /^.{1,80}$/, "QuantumLoop"),
  PRIMARY_COMPANY_SLUG: name("PRIMARY_COMPANY_SLUG", /^[a-z][a-z0-9-]{1,29}$/, "quantumloop"),
  // Most connections held for one company at a time.
  TENANT_DB_POOL: z.coerce.number().int().min(2).default(5),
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
  REALTIME_MAX_SOCKETS: z.coerce.number().int().positive().default(2000),
  // One person's share of those, so a single account cannot take them all.
  REALTIME_MAX_SOCKETS_PER_USER: z.coerce.number().int().positive().default(10),
  // The content security policy: enforce, report (only logged in the browser console), or off.
  CSP_MODE: z.enum(["enforce", "report", "off"]).default("enforce"),
  // Requests allowed per minute: from one address, from one signed-in person, and for one person's
  // downloads and imports. 0 turns that limit off.
  RATE_LIMIT_ADDRESS: z.coerce.number().int().min(0).default(3000),
  RATE_LIMIT_USER: z.coerce.number().int().min(0).default(600),
  RATE_LIMIT_HEAVY: z.coerce.number().int().min(0).default(20),
  DEV_LOGIN: bool,
  // Development only: a super admin code that always works, instead of the one from the app.
  DEV_ADMIN_CODE: z
    .string()
    .default("")
    .refine((v) => /^(\d{6})?$/.test(v), "must be 6 digits"),
});

export type Env = z.infer<typeof schema>;

/**
 * In production every request must come through the proxy on this machine; anything that reached the
 * app directly could claim any X-Forwarded-For it liked. Development keeps every address, so the Vite
 * proxy and phones on the same network still work.
 */
export function defaultListenHost(nodeEnv: string) {
  return nodeEnv === "production" ? "127.0.0.1" : "0.0.0.0";
}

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
  if (parsed.data.DEV_ADMIN_CODE && (parsed.data.NODE_ENV === "production" || !parsed.data.DEV_LOGIN)) {
    console.error("DEV_ADMIN_CODE is only for development, together with DEV_LOGIN.");
    process.exit(1);
  }
  const data = parsed.data;
  data.LISTEN_HOST ||= defaultListenHost(data.NODE_ENV);
  data.CONTROL_DB_NAME ||= `${decodeURIComponent(new URL(data.DATABASE_URL).pathname.slice(1))}_control`;
  data.PLATFORM_DOMAIN ||= new URL(data.APP_URL).hostname;
  return data;
}

export const env = load();
export const isProduction = env.NODE_ENV === "production";
export const googleConfigured = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
