// The control database: the list of companies, the super admins and what they did. It holds no
// company data. Its migrations are in db/control-migrations (bun run db:generate:control).
import type { Appearance, CompanyTheme } from "@crm/shared/appearance";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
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
const day = (name: string) => date(name, { mode: "string" });

/** What a company pays for: modules, a user limit and a price. Changing one can update its companies. */
export const plans = pgTable(
  "plans",
  {
    id: id(),
    name: text("name").notNull(),
    modules: text("modules").array().notNull(),
    maxUsers: integer("max_users"),
    // Whole rupees for each period.
    price: integer("price").notNull().default(0),
    period: text("period").notNull().default("month"),
    trialDays: integer("trial_days").notNull().default(0),
    notes: text("notes").notNull().default(""),
    archivedAt: ts("archived_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("plans_name").on(sql`lower(${t.name})`),
    check("plans_period_check", sql`${t.period} IN ('month', 'year')`),
  ],
);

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
    // Billing, written down by hand: there is no payment gateway.
    planId: integer("plan_id").references(() => plans.id, { onDelete: "set null" }),
    // Whole rupees for each period of the plan; null takes the plan's price.
    price: integer("price"),
    trialEndsAt: day("trial_ends_at"),
    paidUntil: day("paid_until"),
    billingEmail: text("billing_email"),
    // Paused by itself a week after the paid time or trial ends.
    autoPause: boolean("auto_pause").notNull().default(false),
    // The last reminder sent to its managers, so none goes twice: "<due day>:<stage>".
    billingNotice: text("billing_notice"),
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
    // How they see this site; null is the standard look.
    appearance: jsonb("appearance").$type<Appearance>(),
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

/** A payment written down by a super admin. It moves the company's paid-until day forward. */
export const payments = pgTable(
  "payments",
  {
    id: id(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    paidOn: day("paid_on").notNull(),
    coversUntil: day("covers_until").notNull(),
    method: text("method").notNull().default(""),
    reference: text("reference").notNull().default(""),
    note: text("note").notNull().default(""),
    recordedBy: text("recorded_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("payments_tenant").on(t.tenantId, t.paidOn)],
);

/** A message shown at the top of the app, to every company or to some. */
export const announcements = pgTable("announcements", {
  id: id(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  tone: text("tone").notNull().default("info"),
  startsAt: ts("starts_at").notNull().defaultNow(),
  endsAt: ts("ends_at"),
  // Null: every company.
  tenantIds: integer("tenant_ids").array(),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
});

/** A question from a company's manager to the people who run the platform. */
export const helpRequests = pgTable(
  "help_requests",
  {
    id: id(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    // In the company's own database.
    userId: integer("user_id").notNull(),
    userName: text("user_name").notNull(),
    subject: text("subject").notNull(),
    // open: waiting for support; answered: waiting for the company; closed.
    status: text("status").notNull().default("open"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("help_requests_tenant").on(t.tenantId, t.updatedAt),
    index("help_requests_status").on(t.status, t.updatedAt),
    check("help_requests_status_check", sql`${t.status} IN ('open', 'answered', 'closed')`),
  ],
);

export const helpMessages = pgTable(
  "help_messages",
  {
    id: id(),
    requestId: integer("request_id")
      .notNull()
      .references(() => helpRequests.id, { onDelete: "cascade" }),
    fromSupport: boolean("from_support").notNull(),
    authorName: text("author_name").notNull(),
    body: text("body").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("help_messages_request").on(t.requestId, t.id)],
);
