// Postgres schema for QuantumLoop CRM v2. Table and column names follow the Flask SQLite
// schema (app.py L184-653, L4128-4270, L5707-5724) so the import stays mechanical. Type changes
// follow PLAN section 5.2.
import { REACHES } from "@crm/shared/access";
import type { Appearance } from "@crm/shared/appearance";
import type { LayoutItem } from "@crm/shared/dashboard";
import type { EmailDesign, EmailTemplate, EmailValues, SmtpSecurity } from "@crm/shared/email";
import { ROLES, VISIT_STATUSES } from "@crm/shared/enums";
import { EMPLOYMENT_KEYS } from "@crm/shared/people";
import type { ClosedAs, CustomValues, PaidExtent, RecordConfig, VisitRules } from "@crm/shared/records";
import { type SQL, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () => integer("id").primaryKey().generatedByDefaultAsIdentity();
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();
const day = (name: string) => date(name, { mode: "string" });
const money = (name: string) => numeric(name, { precision: 14, scale: 2, mode: "number" });
const qty = (name: string) => numeric(name, { precision: 14, scale: 3, mode: "number" });
const pct = (name: string) => numeric(name, { precision: 6, scale: 3, mode: "number" });

function inList(col: AnyPgColumn, list: readonly string[]): SQL {
  const values = list.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
  return sql`${col} IN (${sql.raw(values)})`;
}
const hhmm = (col: AnyPgColumn) => sql`${col} IS NULL OR ${col} ~ '^[0-2][0-9]:[0-5][0-9]$'`;

// ---------- People ----------

export const users = pgTable(
  "users",
  {
    id: id(),
    username: text("username").notNull(),
    name: text("name").notNull(),
    role: text("role").notNull(),
    email: text("email"),
    googleSub: text("google_sub"),
    lastLoginAt: ts("last_login_at"),
    createdAt: createdAt(),
    // Profile. The picture is a file under avatars/; dob and the HR details are private to the
    // person and managers.
    avatarStored: text("avatar_stored"),
    phone: text("phone"),
    dob: day("dob"),
    joinedOn: day("joined_on"),
    employeeCode: text("employee_code"),
    bloodGroup: text("blood_group"),
    emergencyName: text("emergency_name"),
    emergencyPhone: text("emergency_phone"),
    // Recorded when they join (shared/people.ts). Address and the second number are private like the
    // above; department and designation are shown to colleagues.
    altPhone: text("alt_phone"),
    homeAddress: text("home_address"),
    department: text("department"),
    designation: text("designation"),
    employmentType: text("employment_type"),
    // Which documents were checked, never the documents themselves.
    docsChecked: text("docs_checked").array().notNull().default(sql`'{}'::text[]`),
    docsOther: text("docs_other"),
    docsCheckedBy: integer("docs_checked_by").references((): AnyPgColumn => users.id, {
      onDelete: "set null",
    }),
    docsCheckedAt: ts("docs_checked_at"),
    // Set when a manager deactivates the account: no sign-in, but everything they did is kept.
    deactivatedAt: ts("deactivated_at"),
    // "suspended" when they are expected back; otherwise they left.
    inactiveKind: text("inactive_kind"),
    // Where they work. Reach by branch, region and team comes from these (lib/scope.ts).
    branchId: integer("branch_id").references((): AnyPgColumn => branches.id, { onDelete: "set null" }),
    reportsTo: integer("reports_to").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    territory: text("territory"),
    // Sign-in with employee ID, phone or email and a password, for people without a Google account.
    passwordHash: text("password_hash"),
    passwordSetAt: ts("password_set_at"),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    // How they chose to see the app; null for the standard look.
    appearance: jsonb("appearance").$type<Appearance>(),
    // Emails this person doesn't want, by kind (shared/email.ts).
    emailOff: text("email_off").array().notNull().default(sql`'{}'::text[]`),
    // When their last live connection closed (shown as "last seen").
    lastSeenAt: ts("last_seen_at"),
  },
  (t) => [
    uniqueIndex("users_username_lower").on(sql`lower(${t.username})`),
    uniqueIndex("users_email_lower")
      .on(sql`lower(${t.email})`)
      .where(sql`${t.email} IS NOT NULL AND btrim(${t.email}) <> ''`),
    uniqueIndex("users_google_sub")
      .on(t.googleSub)
      .where(sql`${t.googleSub} IS NOT NULL AND btrim(${t.googleSub}) <> ''`),
    index("users_branch").on(t.branchId),
    index("users_reports_to").on(t.reportsTo),
    check("users_role_check", inList(t.role, ROLES)),
    check(
      "users_employment_check",
      sql`${t.employmentType} IS NULL OR ${inList(t.employmentType, EMPLOYMENT_KEYS)}`,
    ),
  ],
);

export const branches = pgTable(
  "branches",
  {
    id: id(),
    name: text("name").notNull(),
    /** Branches with the same region belong together. */
    region: text("region").notNull().default(""),
    address: text("address").notNull().default(""),
    // A closed branch keeps its history but takes nobody new.
    closedAt: ts("closed_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("branches_name_lower").on(sql`lower(${t.name})`)],
);

/** Branches a person looks after besides their own. */
export const userBranches = pgTable(
  "user_branches",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    branchId: integer("branch_id")
      .notNull()
      .references(() => branches.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.branchId] })],
);

// Access control (packages/shared/src/access.ts). A role is a set of modules plus a level;
// users.role holds the highest level among a person's roles, so older queries keep working.
export const roles = pgTable(
  "roles",
  {
    id: id(),
    // Set for the preset roles that ship with the app; null for a manager's custom roles.
    key: text("key"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    level: text("level").notNull(),
    modules: text("modules").array().notNull(),
    // Whose records the role opens and what it may do for them. Ignored at the manager level,
    // which reaches everyone and may do everything.
    reach: text("reach").notNull().default("own"),
    permissions: text("permissions").array().notNull().default(sql`'{}'::text[]`),
    isPreset: boolean("is_preset").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique("roles_key").on(t.key),
    uniqueIndex("roles_name_lower").on(sql`lower(${t.name})`),
    check("roles_level_check", inList(t.level, ROLES)),
    check("roles_reach_check", inList(t.reach, REACHES)),
  ],
);

export const userRoles = pgTable(
  "user_roles",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: integer("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] }), index("user_roles_role").on(t.roleId)],
);

/** A saved dashboard: a role's, or one person's own. */
export const dashboardLayouts = pgTable(
  "dashboard_layouts",
  {
    id: id(),
    userId: integer("user_id")
      .unique("dashboard_layouts_user")
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: integer("role_id")
      .unique("dashboard_layouts_role")
      .references(() => roles.id, { onDelete: "cascade" }),
    items: jsonb("items").$type<LayoutItem[]>().notNull(),
    updatedBy: integer("updated_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("dashboard_layouts_one_target", sql`(${t.userId} IS NULL) <> (${t.roleId} IS NULL)`)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(), // sha256 of the cookie token
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    userAgent: text("user_agent"),
    // Password sign-ins end sooner than LOGIN_SESSION_DAYS.
    days: integer("days"),
    // Set for a platform support visit: the super admin's name. View only, and never extended.
    support: text("support"),
  },
  (t) => [index("sessions_user").on(t.userId), index("sessions_expires").on(t.expiresAt)],
);

/** When a manager lets the platform's support people look in, until when, and who did. */
export const supportAccess = pgTable("support_access", {
  id: id(),
  allowedBy: integer("allowed_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
  expiresAt: ts("expires_at").notNull(),
  endedAt: ts("ended_at"),
});

export const adminLoginAttempts = pgTable(
  "admin_login_attempts",
  {
    id: id(),
    username: text("username").notNull(),
    remoteAddr: text("remote_addr").notNull(),
    success: boolean("success").notNull().default(false),
    attemptedAt: ts("attempted_at").notNull().defaultNow(),
  },
  (t) => [index("admin_login_attempts_lookup").on(t.username, t.remoteAddr, t.attemptedAt)],
);

// ---------- CRM ----------

export const companies = pgTable(
  "companies",
  {
    id: id(),
    name: text("name").notNull(),
    industry: text("industry"),
    phone: text("phone"),
    alternatePhone: text("alternate_phone"),
    email: text("email"),
    website: text("website"),
    notes: text("notes"),
    billingAddress: text("billing_address"),
    gstin: text("gstin"),
    pan: text("pan"),
    cin: text("cin"),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    pincode: text("pincode"),
    country: text("country").default("India"),
    status: text("status").default("Prospect"),
    accountOwnerId: integer("account_owner_id").references(() => users.id, { onDelete: "set null" }),
    gbpLink: text("gbp_link"),
    custom: jsonb("custom").$type<CustomValues>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: ts("updated_at"),
  },
  (t) => [
    index("companies_name_lower").on(sql`lower(${t.name})`),
    index("companies_owner").on(t.accountOwnerId),
  ],
);

export const contacts = pgTable(
  "contacts",
  {
    id: id(),
    companyId: integer("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    designation: text("designation"),
    phone: text("phone"),
    alternatePhone: text("alternate_phone"),
    email: text("email"),
    linkedin: text("linkedin"),
    notes: text("notes"),
    isPrimary: boolean("is_primary").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: ts("updated_at"),
  },
  (t) => [index("contacts_company").on(t.companyId)],
);

export const leads = pgTable(
  "leads",
  {
    id: id(),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    email: text("email"),
    source: text("source"),
    stage: text("stage").notNull().default("New"),
    tags: text("tags"),
    followUpDate: day("follow_up_date"),
    ownerId: integer("owner_id").references(() => users.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    contactId: integer("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    industry: text("industry"),
    designation: text("designation"),
    alternatePhone: text("alternate_phone"),
    websiteStatus: text("website_status"),
    websiteUrl: text("website_url"),
    websiteQuality: text("website_quality"),
    googlePresence: text("google_presence"),
    socialPresence: text("social_presence"),
    servicesRequired: text("services_required").array().notNull().default(sql`'{}'::text[]`),
    otherServiceDescription: text("other_service_description"),
    decisionMaker: text("decision_maker"),
    interestLevel: text("interest_level"),
    priority: text("priority"),
    budgetRange: text("budget_range"),
    estimatedProjectValue: text("estimated_project_value"),
    expectedTimeline: text("expected_timeline"),
    lostReason: text("lost_reason"),
    qualificationNotes: text("qualification_notes"),
    requirementNotes: text("requirement_notes"),
    internalNotes: text("internal_notes"),
    followupManagerId: integer("followup_manager_id").references(() => users.id, { onDelete: "set null" }),
    followupRequestedBy: integer("followup_requested_by").references(() => users.id, {
      onDelete: "set null",
    }),
    followupNote: text("followup_note"),
    followupRequestedAt: ts("followup_requested_at"),
    // Fields the company added, by field key (record_settings).
    custom: jsonb("custom").$type<CustomValues>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: ts("updated_at"),
  },
  (t) => [
    index("leads_owner").on(t.ownerId),
    index("leads_company").on(t.companyId),
    index("leads_contact").on(t.contactId),
    index("leads_stage").on(t.stage),
    index("leads_created").on(t.createdAt),
    index("leads_follow_up").on(t.followUpDate),
    index("leads_followup_manager").on(t.followupManagerId),
  ],
);

/**
 * How the company set up a kind of record: names, fields, lists and stages. No row means it has changed
 * nothing. leads.stage holds a stage's key, so the stages here are the only check on it.
 */
export const recordSettings = pgTable("record_settings", {
  type: text("type").primaryKey(),
  config: jsonb("config").$type<RecordConfig>().notNull(),
  // Goes up with each save, so two people editing at once cannot undo each other.
  version: integer("version").notNull(),
  updatedAt: ts("updated_at").notNull(),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
});

export const callLogs = pgTable(
  "call_logs",
  {
    id: id(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    outcome: text("outcome"),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("call_logs_lead").on(t.leadId), index("call_logs_user_created").on(t.userId, t.createdAt)],
);

export const leadActivities = pgTable(
  "lead_activities",
  {
    id: id(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    detail: text("detail"),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name"),
    createdAt: createdAt(),
  },
  (t) => [index("lead_activities_lead").on(t.leadId, t.createdAt)],
);

export const leadShares = pgTable(
  "lead_shares",
  {
    id: id(),
    leadId: integer("lead_id")
      .notNull()
      .references(() => leads.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    grantedBy: integer("granted_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [unique("lead_shares_pair").on(t.leadId, t.userId), index("lead_shares_user").on(t.userId)],
);

export const activityLogs = pgTable(
  "activity_logs",
  {
    id: id(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: integer("entity_id"),
    entityLabel: text("entity_label"),
    details: text("details"),
    // The changed fields, as they were and as they became, and why.
    before: jsonb("before").$type<Record<string, unknown>>(),
    after: jsonb("after").$type<Record<string, unknown>>(),
    reason: text("reason"),
    createdAt: createdAt(),
  },
  (t) => [
    index("activity_logs_created").on(t.createdAt),
    index("activity_logs_entity").on(t.entityType, t.entityId),
    index("activity_logs_user").on(t.userId),
    index("activity_logs_action").on(t.action),
  ],
);

// ---------- Field sales ----------

export const fieldWorkSessions = pgTable(
  "field_work_sessions",
  {
    id: id(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    workDate: day("work_date").notNull(),
    startedAt: ts("started_at").notNull(),
    endedAt: ts("ended_at"),
    endSource: text("end_source"),
    status: text("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("field_work_sessions_user_date").on(t.userId, t.workDate),
    index("field_work_sessions_status").on(t.status),
  ],
);

export const fieldVisits = pgTable(
  "field_visits",
  {
    id: id(),
    leadId: integer("lead_id").references(() => leads.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    assignedTo: integer("assigned_to").references(() => users.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    origin: text("origin").notNull(),
    scheduledDate: day("scheduled_date").notNull(),
    scheduledTime: text("scheduled_time"),
    locationAddress: text("location_address").notNull(),
    purpose: text("purpose").notNull(),
    contactPerson: text("contact_person"),
    contactDesignation: text("contact_designation"),
    contactPhone: text("contact_phone"),
    contactEmail: text("contact_email"),
    status: text("status").notNull().default("scheduled"),
    sessionId: integer("session_id").references(() => fieldWorkSessions.id, { onDelete: "set null" }),
    checkinAt: ts("checkin_at"),
    checkinLat: doublePrecision("checkin_lat"),
    checkinLng: doublePrecision("checkin_lng"),
    checkinAccuracy: doublePrecision("checkin_accuracy"),
    locationStatus: text("location_status"),
    completedAt: ts("completed_at"),
    peopleMet: text("people_met"),
    discussion: text("discussion"),
    outcome: text("outcome"),
    notes: text("notes"),
    nextAction: text("next_action"),
    followUpDate: day("follow_up_date"),
    noCardReason: text("no_card_reason"),
    noCardExplanation: text("no_card_explanation"),
    submittedAt: ts("submitted_at"),
    reviewStatus: text("review_status"),
    reviewedBy: integer("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
    reviewComment: text("review_comment"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("field_visits_assignee_date").on(t.assignedTo, t.scheduledDate),
    index("field_visits_review").on(t.reviewStatus),
    index("field_visits_lead").on(t.leadId),
    index("field_visits_company").on(t.companyId),
    index("field_visits_session").on(t.sessionId),
    check("field_visits_status_check", inList(t.status, VISIT_STATUSES)),
    check("field_visits_time_check", hhmm(t.scheduledTime)),
  ],
);

export const fieldVisitPhotos = pgTable(
  "field_visit_photos",
  {
    id: id(),
    visitId: integer("visit_id")
      .notNull()
      .references(() => fieldVisits.id, { onDelete: "cascade" }),
    photoType: text("photo_type").notNull(),
    storedName: text("stored_name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    capturedAt: ts("captured_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("field_visit_photos_visit").on(t.visitId)],
);

// ---------- Billing ----------

export const companySettings = pgTable(
  "company_settings",
  {
    id: integer("id").primaryKey(),
    name: text("name"),
    addressLines: text("address_lines"),
    website: text("website"),
    gstin: text("gstin"),
    pan: text("pan"),
    bankName: text("bank_name"),
    ifsc: text("ifsc"),
    accountNo: text("account_no"),
    bankBranch: text("bank_branch"),
    upiId: text("upi_id"),
    defaultTerms: text("default_terms"),
    defaultNotes: text("default_notes"),
    invoicePrefix: text("invoice_prefix").default("QL"),
    // Offered when adding people (Customise, Company).
    departments: text("departments").array().notNull().default(sql`'{}'::text[]`),
    designations: text("designations").array().notNull().default(sql`'{}'::text[]`),
  },
  (t) => [check("company_settings_single", sql`${t.id} = 1`)],
);

export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    invoiceNo: text("invoice_no").notNull().unique(),
    invoiceDate: text("invoice_date").notNull(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    billName: text("bill_name").notNull(),
    billAddress: text("bill_address"),
    billGstin: text("bill_gstin"),
    billPan: text("bill_pan"),
    billWebsite: text("bill_website"),
    billContactName: text("bill_contact_name"),
    billContactEmail: text("bill_contact_email"),
    billContactPhone: text("bill_contact_phone"),
    shipName: text("ship_name"),
    shipAddress: text("ship_address"),
    shipGstin: text("ship_gstin"),
    shipPan: text("ship_pan"),
    shipWebsite: text("ship_website"),
    shipState: text("ship_state"),
    notes: text("notes"),
    terms: text("terms"),
    taxMode: text("tax_mode").notNull().default("INTRA"),
    cgstPct: pct("cgst_pct").notNull().default(9),
    sgstPct: pct("sgst_pct").notNull().default(9),
    igstPct: pct("igst_pct").notNull().default(0),
    receivedAmount: money("received_amount").notNull().default(0),
    totalAmount: money("total_amount").notNull().default(0),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("invoices_company").on(t.companyId)],
);

export const invoiceItems = pgTable(
  "invoice_items",
  {
    id: id(),
    invoiceId: integer("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    itemName: text("item_name").notNull(),
    code: text("code"),
    qty: qty("qty").notNull(),
    rate: money("rate").notNull(),
    taxPct: pct("tax_pct").notNull(),
  },
  (t) => [index("invoice_items_invoice").on(t.invoiceId)],
);

// ---------- Projects ----------

export const projects = pgTable(
  "projects",
  {
    id: id(),
    name: text("name").notNull(),
    leadId: integer("lead_id").references(() => leads.id, { onDelete: "set null" }),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    projectManagerId: integer("project_manager_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    projectType: text("project_type"),
    deliverables: text("deliverables").array().notNull().default(sql`'{}'::text[]`),
    status: text("status").notNull().default("Planning"),
    priority: text("priority").notNull().default("Medium"),
    startDate: day("start_date"),
    targetDate: day("target_date"),
    budget: money("budget"),
    description: text("description"),
    custom: jsonb("custom").$type<CustomValues>().notNull().default({}),
    // How it ended, from what its status means (records.ts closedAs); null while it goes on.
    closedAs: text("closed_as").$type<ClosedAs>(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("projects_manager").on(t.projectManagerId, t.status),
    index("projects_company").on(t.companyId),
  ],
);

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addedAt: ts("added_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index("project_members_user").on(t.userId)],
);

/** Legacy table, already migrated into work_tasks by the Flask app. Kept as a read-only archive. */
export const projectTasks = pgTable("project_tasks", {
  id: integer("id").primaryKey(),
  projectId: integer("project_id"),
  title: text("title").notNull(),
  description: text("description"),
  assigneeId: integer("assignee_id"),
  startDate: day("start_date"),
  dueDate: day("due_date"),
  priority: text("priority"),
  status: text("status"),
  estimatedHours: numeric("estimated_hours", { mode: "number" }),
  createdBy: integer("created_by"),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
  completedAt: ts("completed_at"),
});

export const projectPersonalNotes = pgTable(
  "project_personal_notes",
  {
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    revision: integer("revision").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

export const projectActivities = pgTable(
  "project_activities",
  {
    id: id(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    event: text("event").notNull(),
    detail: text("detail"),
    createdAt: createdAt(),
  },
  (t) => [index("project_activities_project").on(t.projectId, t.createdAt)],
);

// ---------- Tasks ----------

export const workTasks = pgTable(
  "work_tasks",
  {
    id: id(),
    parentId: integer("parent_id").references((): AnyPgColumn => workTasks.id, { onDelete: "cascade" }),
    projectId: integer("project_id").references(() => projects.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status").notNull().default("To Do"),
    priority: text("priority"),
    startDate: day("start_date"),
    dueDate: day("due_date"),
    startTime: text("start_time"),
    dueTime: text("due_time"),
    estimateMinutes: integer("estimate_minutes"),
    repeat: text("repeat"),
    nextTaskId: integer("next_task_id").references((): AnyPgColumn => workTasks.id, { onDelete: "set null" }),
    legacyProjectTaskId: integer("legacy_project_task_id"),
    caseId: integer("case_id").references((): AnyPgColumn => cases.id, { onDelete: "set null" }),
    // The due date before it was last moved, and why it was.
    movedFrom: day("moved_from"),
    moveReason: text("move_reason"),
    // Why it was cancelled or could not be done.
    closeReason: text("close_reason"),
    custom: jsonb("custom").$type<CustomValues>().notNull().default({}),
    // How it ended, from what its status means (records.ts closedAs); null while it is open. Companies name
    // their own statuses, so queries go by this and never by a status.
    closedAs: text("closed_as").$type<ClosedAs>(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    completedAt: ts("completed_at"),
  },
  (t) => [
    index("work_tasks_status").on(t.status, t.parentId),
    index("work_tasks_project").on(t.projectId),
    index("work_tasks_parent").on(t.parentId),
    index("work_tasks_due").on(t.dueDate),
    index("work_tasks_case").on(t.caseId),
    check("work_tasks_start_time_check", hhmm(t.startTime)),
    check("work_tasks_due_time_check", hhmm(t.dueTime)),
  ],
);

/** Strict: what always holds for tasks linked to a case then holds for every task. */
export const taskSettings = pgTable("task_settings", {
  id: integer("id").primaryKey().default(1),
  strict: boolean("strict").notNull().default(false),
});

export const workTaskAssignees = pgTable(
  "work_task_assignees",
  {
    taskId: integer("task_id")
      .notNull()
      .references(() => workTasks.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.userId] }), index("work_task_assignees_user").on(t.userId)],
);

export const workTaskTags = pgTable(
  "work_task_tags",
  {
    taskId: integer("task_id")
      .notNull()
      .references(() => workTasks.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.tag] })],
);

export const workTaskEvents = pgTable(
  "work_task_events",
  {
    id: id(),
    taskId: integer("task_id")
      .notNull()
      .references(() => workTasks.id, { onDelete: "cascade" }),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("activity"),
    body: text("body").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("work_task_events_task").on(t.taskId, t.id)],
);

export const workTaskFiles = pgTable(
  "work_task_files",
  {
    id: id(),
    taskId: integer("task_id")
      .notNull()
      .references(() => workTasks.id, { onDelete: "cascade" }),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    originalName: text("original_name").notNull(),
    storedName: text("stored_name").notNull().unique(),
    size: integer("size").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("work_task_files_task").on(t.taskId, t.id)],
);

export const workTaskLinks = pgTable(
  "work_task_links",
  {
    id: id(),
    taskId: integer("task_id")
      .notNull()
      .references(() => workTasks.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    label: text("label").notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    removedAt: ts("removed_at"),
  },
  (t) => [unique("work_task_links_task_url").on(t.taskId, t.url)],
);

export const workTaskTime = pgTable(
  "work_task_time",
  {
    id: id(),
    taskId: integer("task_id")
      .notNull()
      .references(() => workTasks.id, { onDelete: "cascade" }),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    startedAt: ts("started_at").notNull(),
    endedAt: ts("ended_at"),
    seconds: integer("seconds").notNull().default(0),
  },
  (t) => [
    index("work_task_time_task").on(t.taskId, t.id),
    index("work_task_time_user_started").on(t.userId, t.startedAt),
    uniqueIndex("work_task_time_running").on(t.userId).where(sql`${t.endedAt} IS NULL`),
  ],
);

// ---------- Personal ----------

export const personalReminders = pgTable(
  "personal_reminders",
  {
    id: id(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    notes: text("notes"),
    remindAt: ts("remind_at").notNull(),
    completed: boolean("completed").notNull().default(false),
    repeatUnit: text("repeat_unit").notNull().default(""),
    repeatEvery: integer("repeat_every").notNull().default(1),
    repeatDays: integer("repeat_days").array().notNull().default(sql`'{}'::integer[]`),
    repeatUntil: day("repeat_until"),
    snoozedUntil: ts("snoozed_until"),
  },
  (t) => [index("personal_reminders_user_time").on(t.userId, t.remindAt)],
);

// A Google Meet meeting started or scheduled from the CRM. The link is made once with the maker's
// Google account and never changes. Everyone in it, the maker included, has a meeting_people row;
// reminded_at is when their "starts in 5 minutes" notice went out, so it goes out once.
export const meetings = pgTable(
  "meetings",
  {
    id: id(),
    title: text("title").notNull(),
    notes: text("notes"),
    startsAt: ts("starts_at").notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(30),
    meetUrl: text("meet_url").notNull(),
    meetCode: text("meet_code"),
    /** Google's name for the meeting space ("spaces/…"). */
    spaceName: text("space_name"),
    /** Started on the spot rather than planned for a time. */
    instant: boolean("instant").notNull().default(false),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    cancelledAt: ts("cancelled_at"),
    createdAt: createdAt(),
  },
  (t) => [index("meetings_starts").on(t.startsAt)],
);

export const meetingPeople = pgTable(
  "meeting_people",
  {
    meetingId: integer("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    remindedAt: ts("reminded_at"),
  },
  (t) => [primaryKey({ columns: [t.meetingId, t.userId] }), index("meeting_people_user").on(t.userId)],
);

// A group conversation. Members are in chat_group_members; messages are chat_messages rows with
// group_id set (and no recipient).
export const chatGroups = pgTable("chat_groups", {
  id: id(),
  name: text("name").notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const chatGroupMembers = pgTable(
  "chat_group_members",
  {
    groupId: integer("group_id")
      .notNull()
      .references(() => chatGroups.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    isAdmin: boolean("is_admin").notNull().default(false),
    // The newest message this member has read; group messages have no per-message read flag.
    lastReadId: integer("last_read_id").notNull().default(0),
    joinedAt: ts("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index("chat_group_members_user").on(t.userId)],
);

// One row per message: a direct message has recipient_id, a group message has group_id.
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: id(),
    senderId: integer("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipientId: integer("recipient_id").references(() => users.id, { onDelete: "cascade" }),
    groupId: integer("group_id").references(() => chatGroups.id, { onDelete: "cascade" }),
    // May be empty when the message carries attachments.
    body: text("body").notNull(),
    sentAt: ts("sent_at").notNull().defaultNow(),
    isRead: boolean("is_read").notNull().default(false),
    clientId: text("client_id").notNull(),
  },
  (t) => [
    unique("chat_messages_client").on(t.senderId, t.clientId),
    index("chat_messages_pair").on(t.senderId, t.recipientId, t.id),
    index("chat_messages_unread").on(t.recipientId, t.senderId, t.id).where(sql`${t.isRead} = false`),
    index("chat_messages_group").on(t.groupId, t.id).where(sql`${t.groupId} IS NOT NULL`),
    check("chat_messages_not_self", sql`${t.senderId} <> ${t.recipientId}`),
    check("chat_messages_target", sql`(${t.recipientId} IS NULL) <> (${t.groupId} IS NULL)`),
  ],
);

// Files sent with a message, stored on disk as chat_files/<stored_name>.
export const chatAttachments = pgTable(
  "chat_attachments",
  {
    id: id(),
    messageId: integer("message_id")
      .notNull()
      .references(() => chatMessages.id, { onDelete: "cascade" }),
    originalName: text("original_name").notNull(),
    storedName: text("stored_name").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: createdAt(),
    // Set when the file was deleted from the conversation: the file on disk is gone and the row
    // stays so the message can say an attachment was removed.
    removedAt: ts("removed_at"),
    removedBy: integer("removed_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    index("chat_attachments_message").on(t.messageId),
    unique("chat_attachments_stored").on(t.storedName),
  ],
);

// Renewals (packages/shared/src/renewals.ts): a recurring service a client pays for, and one row
// per renewal of it. Exactly one cycle of an active service is open (closed_at is null).
export const renewalServices = pgTable(
  "renewal_services",
  {
    id: id(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    // What is renewed: the domain name, the hosting plan, the AMC scope.
    name: text("name").notNull(),
    vendor: text("vendor").notNull().default(""),
    quantity: integer("quantity").notNull().default(1),
    cycleMonths: integer("cycle_months").notNull().default(12),
    startDate: day("start_date"),
    nextDue: day("next_due").notNull(),
    clientPrice: money("client_price").notNull().default(0),
    // What it costs us at the vendor. Shown to managers only.
    vendorCost: money("vendor_cost").notNull().default(0),
    vendorAutoRenew: boolean("vendor_auto_renew").notNull().default(false),
    status: text("status").notNull().default("active"),
    ownerId: integer("owner_id").references(() => users.id, { onDelete: "set null" }),
    notes: text("notes").notNull().default(""),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("renewal_services_due").on(t.status, t.nextDue),
    index("renewal_services_company").on(t.companyId),
    index("renewal_services_owner").on(t.ownerId),
  ],
);

export const renewalCycles = pgTable(
  "renewal_cycles",
  {
    id: id(),
    serviceId: integer("service_id")
      .notNull()
      .references(() => renewalServices.id, { onDelete: "cascade" }),
    dueDate: day("due_date").notNull(),
    // upcoming, contacted, invoiced, paid; closed as renewed or not_renewing.
    status: text("status").notNull().default("upcoming"),
    amount: money("amount").notNull().default(0),
    // The invoice raised for this renewal, if one was started from it.
    invoiceId: integer("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
    // Lead times (days before the due date) already reminded about; -1 is the overdue reminder.
    remindedDays: integer("reminded_days").array().notNull().default(sql`'{}'::integer[]`),
    closedAt: ts("closed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("renewal_cycles_once").on(t.serviceId, t.dueDate),
    index("renewal_cycles_open").on(t.dueDate).where(sql`${t.closedAt} IS NULL`),
  ],
);

// The follow-up trail of a renewal: status changes, notes and contacts with the client.
export const renewalEvents = pgTable(
  "renewal_events",
  {
    id: id(),
    cycleId: integer("cycle_id")
      .notNull()
      .references(() => renewalCycles.id, { onDelete: "cascade" }),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    body: text("body").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("renewal_events_cycle").on(t.cycleId, t.id)],
);

// A manager's own reminder times for a type, in days before the due date. No row: the defaults.
export const renewalLeadTimes = pgTable("renewal_lead_times", {
  type: text("type").primaryKey(),
  days: integer("days").array().notNull(),
});

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    taskId: integer("task_id").references(() => workTasks.id, { onDelete: "cascade" }),
    leadId: integer("lead_id").references(() => leads.id, { onDelete: "cascade" }),
    renewalId: integer("renewal_id").references(() => renewalServices.id, { onDelete: "cascade" }),
    caseId: integer("case_id").references((): AnyPgColumn => cases.id, { onDelete: "cascade" }),
    meetingId: integer("meeting_id").references(() => meetings.id, { onDelete: "cascade" }),
    actorId: integer("actor_id").references(() => users.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    body: text("body"),
    dueOn: day("due_on"),
    createdAt: createdAt(),
    readAt: ts("read_at"),
  },
  (t) => [
    index("notifications_unread").on(t.userId, t.readAt, t.id),
    index("notifications_task").on(t.taskId),
    index("notifications_lead").on(t.leadId),
    index("notifications_case").on(t.caseId),
    uniqueIndex("notifications_due_once")
      .on(t.userId, t.kind, t.taskId, t.dueOn)
      .where(sql`${t.dueOn} IS NOT NULL`),
  ],
);

// ---------- Attendance ----------

// One row per person per day they punched in. The day's status (present, WFH, leave, holiday…) is
// worked out from this row, the holiday list and the working days (packages/shared/attendance.ts).
export const attendanceDays = pgTable(
  "attendance_days",
  {
    id: id(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: day("day").notNull(),
    // office | wfh, chosen by the person (trusted).
    mode: text("mode").notNull(),
    punchInAt: ts("punch_in_at").notNull(),
    // Null while they are in; a past day still null is a missed punch-out.
    punchOutAt: ts("punch_out_at"),
    // For WFH: approved | rejected, or null while pending.
    decision: text("decision"),
    decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    // A manager changed the punch times.
    correctedBy: integer("corrected_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("attendance_days_user_day").on(t.userId, t.day),
    index("attendance_days_day").on(t.day),
    check("attendance_days_mode_check", sql`${t.mode} IN ('office', 'wfh')`),
    check(
      "attendance_days_decision_check",
      sql`${t.decision} IS NULL OR ${t.decision} IN ('approved', 'rejected')`,
    ),
  ],
);

export const attendanceHolidays = pgTable("attendance_holidays", {
  id: id(),
  day: day("day").notNull().unique(),
  name: text("name").notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

// A single row (id = 1). working_days: Monday = 0 … Sunday = 6.
export const attendanceSettings = pgTable("attendance_settings", {
  id: integer("id").primaryKey().default(1),
  workingDays: integer("working_days").array().notNull().default(sql`'{0,1,2,3,4,5}'::integer[]`),
  // What people must give when punching. All off: a tap is enough, as it always was.
  selfieIn: boolean("selfie_in").notNull().default(false),
  selfieOut: boolean("selfie_out").notNull().default(false),
  location: boolean("location").notNull().default(false),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// ---------- Email notifications (docs/EMAIL.md) ----------

/** One row: how this company sends email. Off until the connection has worked and a manager switches it on. */
export const emailSettings = pgTable("email_settings", {
  id: integer("id").primaryKey().default(1),
  enabled: boolean("enabled").notNull().default(false),
  host: text("host").notNull().default(""),
  port: integer("port").notNull().default(587),
  security: text("security").$type<SmtpSecurity>().notNull().default("starttls"),
  username: text("username").notNull().default(""),
  // Encrypted (modules/email/secrets.ts). Never sent to a browser.
  passwordSealed: text("password_sealed"),
  fromName: text("from_name").notNull().default(""),
  fromEmail: text("from_email").notNull().default(""),
  replyTo: text("reply_to").notNull().default(""),
  /** When the daily list of tasks goes out, HH:MM in India. */
  dailyAt: text("daily_at").notNull().default("09:00"),
  /** Null: the standard design. */
  design: jsonb("design").$type<EmailDesign>(),
  /** When the mail server last accepted these settings. Null: never, or not since they changed. */
  checkedAt: ts("checked_at"),
  lastError: text("last_error"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** What a company changed about one email. No row: the standard one. */
export const emailTemplates = pgTable("email_templates", {
  kind: text("kind").primaryKey(),
  enabled: boolean("enabled").notNull(),
  template: jsonb("template").$type<EmailTemplate>(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: id(),
    kind: text("kind").notNull(),
    userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** Where it went. Looked up when it is sent, so a changed address is used. */
    toEmail: text("to_email"),
    values: jsonb("values").$type<EmailValues>().notNull(),
    subject: text("subject"),
    // waiting | sending | sent | failed
    status: text("status").notNull().default("waiting"),
    attempts: integer("attempts").notNull().default(0),
    nextAt: ts("next_at").notNull().defaultNow(),
    lastError: text("last_error"),
    /** For what goes once a day. */
    day: day("day"),
    createdAt: createdAt(),
    sentAt: ts("sent_at"),
  },
  (t) => [
    index("email_outbox_waiting").on(t.nextAt).where(sql`${t.status} in ('waiting', 'sending')`),
    uniqueIndex("email_outbox_daily").on(t.userId, t.kind, t.day).where(sql`${t.day} IS NOT NULL`),
  ],
);

// ---------- Google Calendar sync ----------

// One row per person who connected Google Calendar. The refresh token is encrypted (lib/secrets);
// calendar_id is the "QuantumLoop CRM" calendar the app created in their Google account.
export const calendarConnections = pgTable("calendar_connections", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  googleEmail: text("google_email"),
  refreshToken: text("refresh_token").notNull(),
  calendarId: text("calendar_id"),
  // What the person allowed on Google's screen. Empty on connections made before this was kept:
  // those have the calendar permission and nothing else.
  scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
  // active | reconnect (Google refused the token) | error (last sync failed, will retry)
  status: text("status").notNull().default("active"),
  lastError: text("last_error"),
  lastSyncedAt: ts("last_synced_at"),
  connectedAt: ts("connected_at").notNull().defaultNow(),
});

// The Google event made for a task, reminder, lead follow-up or meeting. content_hash is the hash of the
// event last sent, so an unchanged item costs no Google call. detached: the person deleted the
// event in Google, so it is not sent again.
export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: id(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    itemId: integer("item_id").notNull(),
    googleEventId: text("google_event_id").notNull(),
    contentHash: text("content_hash").notNull(),
    detached: boolean("detached").notNull().default(false),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("calendar_events_item").on(t.userId, t.kind, t.itemId),
    check("calendar_events_kind_check", sql`${t.kind} IN ('task', 'reminder', 'lead', 'meeting')`),
  ],
);

// A correction ("I forgot to punch") or a leave request, waiting for or decided by a manager.
// correction: day, mode, punch_in, punch_out (IST "HH:MM"). leave: day … end_day, leave_type.
export const attendanceRequests = pgTable(
  "attendance_requests",
  {
    id: id(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("pending"),
    day: day("day").notNull(),
    endDay: day("end_day"),
    mode: text("mode"),
    punchIn: text("punch_in"),
    punchOut: text("punch_out"),
    leaveType: text("leave_type"),
    reason: text("reason").notNull().default(""),
    decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    createdAt: createdAt(),
  },
  (t) => [
    index("attendance_requests_user").on(t.userId, t.day),
    index("attendance_requests_status").on(t.status),
    check("attendance_requests_kind_check", sql`${t.kind} IN ('correction', 'leave')`),
    check(
      "attendance_requests_status_check",
      sql`${t.status} IN ('pending', 'approved', 'rejected', 'cancelled')`,
    ),
    check(
      "attendance_requests_leave_type_check",
      sql`${t.leaveType} IS NULL OR ${t.leaveType} IN ('casual', 'sick', 'other')`,
    ),
  ],
);

// ---------- Team Work ----------

// What a person says they are working on, for work without a running task timer. Only today's
// status is shown (updated_at in IST today).
export const workStatus = pgTable("work_status", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  projectId: integer("project_id").references(() => projects.id, { onDelete: "set null" }),
  note: text("note").notNull().default(""),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// A person's end-of-day note. Time, tasks and activity for the day are worked out from task
// timers and task history; this holds only what they write.
export const workReports = pgTable(
  "work_reports",
  {
    id: id(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: day("day").notNull(),
    done: text("done").notNull().default(""),
    blockers: text("blockers").notNull().default(""),
    plan: text("plan").notNull().default(""),
    submittedAt: ts("submitted_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [unique("work_reports_user_day").on(t.userId, t.day), index("work_reports_day").on(t.day)],
);

/**
 * Each punch made while the company asks for a selfie or location, with what was given. Kept as it
 * happened; attendance_days holds the day's times.
 */
export const attendancePunches = pgTable(
  "attendance_punches",
  {
    id: id(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: day("day").notNull(),
    kind: text("kind").notNull(), // in | out
    at: ts("at").notNull(),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    accuracy: doublePrecision("accuracy"),
    photo: text("photo"),
    // Why the photo or location is missing. Such a punch waits for someone to look at it.
    note: text("note"),
    needsReview: boolean("needs_review").notNull().default(false),
    reviewedBy: integer("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
  },
  (t) => [
    index("attendance_punches_user_day").on(t.userId, t.day),
    index("attendance_punches_review").on(t.needsReview).where(sql`${t.needsReview}`),
  ],
);

// ---------- Recovery cases ----------

/** Banks and other institutions whose cases are worked. */
export const lenders = pgTable(
  "lenders",
  {
    id: id(),
    name: text("name").notNull(),
    closedAt: ts("closed_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("lenders_name_lower").on(sql`lower(${t.name})`)],
);

export const borrowers = pgTable(
  "borrowers",
  {
    id: id(),
    name: text("name").notNull(),
    phone: text("phone"),
    alternatePhone: text("alternate_phone"),
    address: text("address"),
    area: text("area"),
    alternateAddress: text("alternate_address"),
    guarantorName: text("guarantor_name"),
    guarantorPhone: text("guarantor_phone"),
    // Where the address is, once someone confirmed it: visits are compared with it.
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    pinnedBy: integer("pinned_by").references(() => users.id, { onDelete: "set null" }),
    pinnedAt: ts("pinned_at"),
    // Not to be visited until then: a bereavement, a wedding, an emergency.
    noVisitUntil: day("no_visit_until"),
    noVisitReason: text("no_visit_reason"),
    // To recognise them at a visit. A file in the company's borrowers folder.
    photo: text("photo"),
    photoMime: text("photo_mime"),
    createdAt: createdAt(),
  },
  (t) => [index("borrowers_name_lower").on(sql`lower(${t.name})`)],
);

export const cases = pgTable(
  "cases",
  {
    id: id(),
    lenderId: integer("lender_id")
      .notNull()
      .references(() => lenders.id),
    borrowerId: integer("borrower_id")
      .notNull()
      .references(() => borrowers.id),
    // The branch that works it: managers see the cases of their branches.
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    managerId: integer("manager_id").references(() => users.id, { onDelete: "set null" }),
    assigneeId: integer("assignee_id").references(() => users.id, { onDelete: "set null" }),
    stage: text("stage").notNull(), // a stage's key (record_settings)
    reference: text("reference"),
    loanAccount: text("loan_account"),
    loanCategory: text("loan_category"),
    priority: text("priority"),
    amountDue: money("amount_due"),
    bankBranch: text("bank_branch"),
    mandateRef: text("mandate_ref"),
    instructions: text("instructions"),
    // When the borrower was told that this agency will visit for the bank.
    noticeOn: day("notice_on"),
    custom: jsonb("custom").$type<CustomValues>().notNull().default({}),
    closedAt: ts("closed_at"),
    closeReason: text("close_reason"),
    closeNote: text("close_note"),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("cases_assignee").on(t.assigneeId),
    index("cases_manager").on(t.managerId),
    index("cases_branch").on(t.branchId),
    index("cases_stage").on(t.stage),
    index("cases_borrower").on(t.borrowerId),
    uniqueIndex("cases_lender_reference")
      .on(t.lenderId, sql`lower(${t.reference})`)
      .where(sql`${t.reference} IS NOT NULL AND ${t.reference} <> ''`),
  ],
);

export const caseVisits = pgTable(
  "case_visits",
  {
    id: id(),
    caseId: integer("case_id")
      .notNull()
      .references(() => cases.id, { onDelete: "cascade" }),
    assigneeId: integer("assignee_id").references(() => users.id, { onDelete: "set null" }),
    day: day("day").notNull(),
    timeFrom: text("time_from"),
    timeTo: text("time_to"),
    priority: text("priority"),
    address: text("address").notNull(),
    instructions: text("instructions"),
    // Why it was planned outside the hours borrowers may be contacted.
    windowReason: text("window_reason"),
    status: text("status").notNull().default("scheduled"),
    startedAt: ts("started_at"),
    startLat: doublePrecision("start_lat"),
    startLng: doublePrecision("start_lng"),
    startAccuracy: doublePrecision("start_accuracy"),
    startCheck: text("start_check"),
    startMetres: integer("start_metres"),
    startReason: text("start_reason"),
    // Why there is no photo, when the company asks for one.
    photoReason: text("photo_reason"),
    endedAt: ts("ended_at"),
    endLat: doublePrecision("end_lat"),
    endLng: doublePrecision("end_lng"),
    endAccuracy: doublePrecision("end_accuracy"),
    endCheck: text("end_check"),
    endMetres: integer("end_metres"),
    outcome: text("outcome"),
    remark: text("remark"),
    failReason: text("fail_reason"),
    cancelReason: text("cancel_reason"),
    // The day before it was last moved, and why it was.
    movedFrom: day("moved_from"),
    moveReason: text("move_reason"),
    // Made by the phone when the form is sent, so a repeat after a lost connection is not a second one.
    clientId: text("client_id"),
    correctedAt: ts("corrected_at"),
    correctedBy: integer("corrected_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("case_visits_case").on(t.caseId),
    index("case_visits_assignee_day").on(t.assigneeId, t.day),
    check(
      "case_visits_status_check",
      sql`${t.status} IN ('scheduled', 'started', 'completed', 'unsuccessful', 'cancelled')`,
    ),
    check("case_visits_from_check", hhmm(t.timeFrom)),
    check("case_visits_to_check", hhmm(t.timeTo)),
  ],
);

/** What a borrower promised or says they paid. Information only: no money passes through the app. */
/** Photos taken at the visit, from the camera. Fixed once the visit is submitted. */
export const caseVisitPhotos = pgTable(
  "case_visit_photos",
  {
    id: id(),
    visitId: integer("visit_id")
      .notNull()
      .references(() => caseVisits.id, { onDelete: "cascade" }),
    storedName: text("stored_name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    takenBy: integer("taken_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("case_visit_photos_visit").on(t.visitId)],
);

export const casePayments = pgTable(
  "case_payments",
  {
    id: id(),
    caseId: integer("case_id")
      .notNull()
      .references(() => cases.id, { onDelete: "cascade" }),
    visitId: integer("visit_id").references(() => caseVisits.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // promise | reported
    amount: money("amount").notNull(),
    // reported: full | partial, or null when nobody said.
    extent: text("extent").$type<PaidExtent>(),
    day: day("day").notNull(),
    channel: text("channel"),
    reference: text("reference"),
    note: text("note"),
    // promise: open | kept | broken | withdrawn. reported: unverified | verified | rejected | withdrawn.
    // Withdrawn is a mistake taken back: it counts in no total.
    status: text("status").notNull(),
    decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("case_payments_case").on(t.caseId),
    check("case_payments_amount_check", sql`${t.amount} > 0`),
    check("case_payments_extent_check", sql`${t.extent} IN ('full', 'partial')`),
    check(
      "case_payments_status_check",
      sql`(${t.kind} = 'promise' AND ${t.status} IN ('open', 'kept', 'broken', 'withdrawn')) OR (${t.kind} = 'reported' AND ${t.status} IN ('unverified', 'verified', 'rejected', 'withdrawn'))`,
    ),
  ],
);

export const caseFollowups = pgTable(
  "case_followups",
  {
    id: id(),
    caseId: integer("case_id")
      .notNull()
      .references(() => cases.id, { onDelete: "cascade" }),
    visitId: integer("visit_id").references(() => caseVisits.id, { onDelete: "set null" }),
    // The promise this reminds someone to check: it closes when the promise is decided or withdrawn.
    paymentId: integer("payment_id").references(() => casePayments.id, { onDelete: "set null" }),
    ownerId: integer("owner_id").references(() => users.id, { onDelete: "set null" }),
    day: day("day").notNull(),
    priority: text("priority"),
    reason: text("reason").notNull(),
    status: text("status").notNull().default("open"),
    result: text("result"),
    doneAt: ts("done_at"),
    doneBy: integer("done_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("case_followups_case").on(t.caseId),
    index("case_followups_owner_day").on(t.ownerId, t.day).where(sql`${t.status} = 'open'`),
    check("case_followups_status_check", sql`${t.status} IN ('open', 'done', 'cancelled')`),
  ],
);

/** A case's history. The database refuses to change or delete entries (migration 0014). */
export const caseEvents = pgTable(
  "case_events",
  {
    id: id(),
    caseId: integer("case_id")
      .notNull()
      .references(() => cases.id),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name").notNull(),
    event: text("event").notNull(),
    detail: text("detail").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("case_events_case").on(t.caseId, t.id)],
);

export const caseSettings = pgTable("case_settings", {
  id: integer("id").primaryKey().default(1),
  rules: jsonb("rules").$type<VisitRules>().notNull(),
});

/**
 * Files on leads and cases: a field of type File, or an attachment (no field). Uploaded first and tied
 * to the record when it is saved; ones never tied are cleared away after a day.
 */
export const recordFiles = pgTable(
  "record_files",
  {
    id: id(),
    type: text("type").notNull(),
    recordId: integer("record_id"),
    field: text("field"),
    storedName: text("stored_name").notNull(),
    name: text("name").notNull(),
    size: integer("size").notNull(),
    uploadedBy: integer("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("record_files_record").on(t.type, t.recordId)],
);
