// The control database: the list of companies, the super admins and what they did. It holds no
// company data. Its migrations are in db/control-migrations (bun run db:generate:control).
import type { CompanyTheme } from "@crm/shared/appearance";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () => integer("id").primaryKey().generatedByDefaultAsIdentity();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();

export const tenants = pgTable(
  "tenants",
  {
    id: id(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("creating"),
    isPrimary: boolean("is_primary").notNull().default(false),
    dbName: text("db_name").notNull(),
    domain: text("domain"),
    modules: text("modules").array().notNull(),
    // The company's own choices, within what its plan allows (modules/customize).
    displayName: text("display_name"),
    logo: text("logo"),
    icon: text("icon"),
    theme: jsonb("theme").$type<CompanyTheme>(),
    modulesOff: text("modules_off").array().notNull().default(sql`'{}'::text[]`),
    maxUsers: integer("max_users"),
    emailDomain: text("email_domain"),
    // The first manager, created with the company.
    adminName: text("admin_name"),
    adminEmail: text("admin_email"),
    notes: text("notes").notNull().default(""),
    suspendedAt: ts("suspended_at"),
    suspendReason: text("suspend_reason"),
    // The setup it starts with (shared/templates.ts).
    template: text("template").notNull().default("blank"),
    // Paused and waiting to be deleted for good on this day.
    deleteAfter: ts("delete_after"),
    deleteReason: text("delete_reason"),
    // Why creating the company or its last database update failed.
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tenants_slug").on(t.slug),
    uniqueIndex("tenants_db_name").on(t.dbName),
    uniqueIndex("tenants_domain").on(t.domain),
    uniqueIndex("tenants_one_primary").on(t.isPrimary).where(sql`${t.isPrimary}`),
    check("tenants_status_check", sql`${t.status} IN ('creating', 'active', 'suspended', 'failed')`),
  ],
);

export const platformAdmins = pgTable(
  "platform_admins",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash"),
    // Encrypted (lib/seal.ts). Only used for sign-in once the first code has been confirmed.
    totpSecret: text("totp_secret"),
    totpConfirmedAt: ts("totp_confirmed_at"),
    // The last 30-second step used, so a code works once.
    totpLastStep: integer("totp_last_step").notNull().default(0),
    // A one-time link to choose a password and add the authenticator app.
    setupTokenHash: text("setup_token_hash"),
    setupExpiresAt: ts("setup_expires_at"),
    disabledAt: ts("disabled_at"),
    lastLoginAt: ts("last_login_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("platform_admins_email").on(sql`lower(${t.email})`)],
);

export const platformSessions = pgTable(
  "platform_sessions",
  {
    id: text("id").primaryKey(), // sha256 of the cookie token
    adminId: integer("admin_id")
      .notNull()
      .references(() => platformAdmins.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: ts("expires_at").notNull(),
    userAgent: text("user_agent"),
  },
  (t) => [index("platform_sessions_admin").on(t.adminId)],
);

export const platformLoginAttempts = pgTable(
  "platform_login_attempts",
  {
    id: id(),
    email: text("email").notNull(),
    remoteAddr: text("remote_addr").notNull(),
    attemptedAt: ts("attempted_at").notNull().defaultNow(),
  },
  (t) => [index("platform_login_attempts_at").on(t.attemptedAt)],
);

/** A one-time pass that carries a super admin to a company's address, where it becomes a session. */
export const supportTickets = pgTable("support_tickets", {
  id: text("id").primaryKey(), // sha256 of the token
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  adminName: text("admin_name").notNull(),
  reason: text("reason").notNull(),
  expiresAt: ts("expires_at").notNull(),
});

export const platformAudit = pgTable(
  "platform_audit",
  {
    id: id(),
    adminId: integer("admin_id").references(() => platformAdmins.id, { onDelete: "set null" }),
    adminName: text("admin_name").notNull(),
    action: text("action").notNull(),
    tenantId: integer("tenant_id").references(() => tenants.id, { onDelete: "set null" }),
    tenantName: text("tenant_name"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("platform_audit_created").on(t.createdAt)],
);
