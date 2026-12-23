// What a company can change about a kind of record: its name, fields, dropdown lists and stages.
//
// Built-in fields are database columns that other parts of the app rely on, so they can be renamed,
// required or hidden but never deleted or given another type. Fields a company adds are kept together
// in the record's `custom` column. Stages and options have a fixed key that records store and a label
// people see, so renaming one never touches a record. A stage's `kind` is what the app acts on.

import type { ModuleKey } from "./access";
import {
  BUDGET_RANGES,
  CALL_OUTCOMES,
  DECISION_MAKER_OPTIONS,
  GOOGLE_PRESENCE,
  INTEREST_LEVELS,
  LOST_REASONS,
  PRIORITIES,
  PROJECT_DELIVERABLES,
  PROJECT_TYPES,
  SERVICES,
  SOCIAL_PRESENCE,
  TASK_PRIORITIES,
  WEBSITE_QUALITY,
  WEBSITE_STATUS,
} from "./enums";
import { isIsoDate } from "./time";

export const FIELD_TYPES = {
  text: "Short text",
  long_text: "Long text",
  number: "Number",
  money: "Amount (₹)",
  date: "Date",
  yes_no: "Yes or no",
  choice: "Dropdown",
  multi_choice: "Tick several",
  phone: "Phone",
  email: "Email",
  link: "Web link",
  person: "Colleague",
  file: "File",
} as const;
export type FieldType = keyof typeof FIELD_TYPES;
export const hasOptions = (t: FieldType) => t === "choice" || t === "multi_choice";

/** `off`: no longer offered, but records that have it still show its label. */
export type Option = { key: string; label: string; off?: boolean };

export type FieldDef = {
  key: string;
  label: string;
  type: FieldType;
  section: string;
  hint: string;
  required: boolean;
  hidden: boolean;
  /** Also shown in the list, and offered as a filter when it is a dropdown. */
  inList: boolean;
  options: Option[];
  builtIn: boolean;
};

export const STAGE_TONES = ["neutral", "blue", "violet", "orange", "warning", "danger", "success"] as const;
export type StageTone = (typeof STAGE_TONES)[number];
export const STAGE_KINDS = {
  open: "In progress",
  won: "Finished: won",
  lost: "Finished: lost",
  stopped: "Finished: cancelled",
} as const;
export type StageKind = keyof typeof STAGE_KINDS;

export type StageDef = {
  key: string;
  label: string;
  kind: StageKind;
  tone: StageTone;
  /** Stages it may move to next; null for any. */
  next: string[] | null;
  /** Only people who look after others may move a record here. */
  restricted: boolean;
  /** Counted on the managers' dashboard. */
  highlight: boolean;
};

export type RecordConfig = {
  names: { one: string; many: string };
  sections: Array<{ key: string; label: string }>;
  fields: FieldDef[];
  stages: StageDef[];
  /** Where a record goes when someone hands its follow-up to a manager; null leaves it. */
  followUpStage: string | null;
  lists: Record<ListKey, Option[]>;
};

/** Lists that belong to a kind of record rather than to one of its fields. */
export type ListKey = "lostReasons" | "callOutcomes" | "visitOutcomes" | "failReasons";

export const RECORD_TYPES = ["lead", "case", "task", "project", "company"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

/** What differs between kinds of record on the Customise page. */
export const RECORD_INFO: Record<
  RecordType,
  {
    module: ModuleKey;
    /** Asked for outside the fields. */
    always: string;
    /** What its stages are called. */
    stages: "Stages" | "Statuses";
    /** What a stage can mean; a kind left out is not offered. */
    kinds: Partial<Record<StageKind, string>>;
    /** Kinds the app itself moves records to, so one of each must stay. */
    needs: StageKind[];
    /** A follow-up can move it to a stage. */
    followUp: boolean;
    kindHelp: string;
    lists: Array<{ key: ListKey; label: string; description: string }>;
    /** Already columns of the list. */
    listed: string[];
  }
> = {
  lead: {
    module: "leads",
    always: "Company and contact name",
    stages: "Stages",
    needs: [],
    followUp: true,
    kinds: { open: "In progress", won: "Finished: won", lost: "Finished: lost" },
    kindHelp:
      "“Finished: won” counts towards conversion and can become a project. “Finished: lost” asks for a reason. Neither shows as overdue.",
    lists: [
      {
        key: "lostReasons",
        label: "Reasons for losing one",
        description: "Asked when it moves to a lost stage. Leave the list empty to stop asking.",
      },
      { key: "callOutcomes", label: "Call outcomes", description: "Offered when someone logs a call." },
    ],
    listed: ["interestLevel", "followUpDate", "phone"],
  },
  case: {
    module: "cases",
    always: "Lender and borrower name",
    stages: "Stages",
    needs: [],
    followUp: true,
    kinds: { open: "In progress", won: "Finished: resolved", lost: "Finished: closed, with a reason" },
    kindHelp:
      "Finishing or reopening a case needs the permission to close cases. Its open visits and follow-ups are cancelled.",
    lists: [
      {
        key: "visitOutcomes",
        label: "Visit outcomes",
        description: "What the field executive chooses after a completed visit.",
      },
      {
        key: "failReasons",
        label: "Reasons a visit failed",
        description: "Asked when a visit could not be completed.",
      },
      { key: "lostReasons", label: "Closing reasons", description: "Asked when a case is closed." },
    ],
    listed: ["reference", "priority", "amountDue", "area"],
  },
  task: {
    module: "tasks",
    always: "The name, status and people",
    stages: "Statuses",
    kinds: {
      open: "Still to do",
      won: "Finished: done",
      lost: "Finished: could not be done",
      stopped: "Finished: cancelled",
    },
    needs: ["won", "stopped"],
    followUp: false,
    kindHelp:
      "Reports, reminders and repeating tasks go by the meaning, whatever the status is called. “Could not be done” and “cancelled” ask for a reason.",
    lists: [],
    listed: ["priority", "dueDate", "tags", "description", "repeat", "startDate", "estimate"],
  },
  project: {
    module: "projects",
    always: "The name, owner, team, client and status",
    stages: "Statuses",
    kinds: { open: "In progress", won: "Finished: completed", stopped: "Finished: cancelled" },
    needs: ["won"],
    followUp: false,
    kindHelp: "A finished project is never past its target date.",
    lists: [],
    listed: ["projectType", "priority", "startDate", "targetDate", "budget", "deliverables", "description"],
  },
  company: {
    module: "companies",
    always: "The name, status and account owner",
    stages: "Statuses",
    kinds: { open: "In use" },
    needs: [],
    followUp: false,
    kindHelp: "",
    lists: [],
    listed: ["industry", "phone", "city"],
  },
};
export const MAX_HIGHLIGHTS = 3;

const options = (list: readonly string[]): Option[] => list.map((v) => ({ key: v, label: v }));

type BuiltIn = {
  key: string;
  label: string;
  type: FieldType;
  section: string;
  hint?: string;
  options?: readonly string[];
  /** Cannot be hidden: the app needs it. */
  locked?: boolean;
  /** Asked when adding; afterwards it belongs to the contact or company. */
  addOnly?: boolean;
  /** Required until a company says otherwise. */
  required?: boolean;
  /** Filled in afterwards, so it can't be made required. */
  later?: boolean;
  /** People may also type an option of their own. */
  typed?: boolean;
  /** Specific to a web agency: hidden in a new company until someone wants it. */
  agency?: boolean;
  /** Shown only when another field includes a value. */
  showWhen?: { field: string; value: string };
};

export const LEAD_BUILT_INS: BuiltIn[] = [
  {
    key: "decisionMaker",
    label: "Decision maker",
    type: "choice",
    section: "qualification",
    options: DECISION_MAKER_OPTIONS,
  },
  {
    key: "interestLevel",
    label: "Interest level",
    type: "choice",
    section: "qualification",
    options: INTEREST_LEVELS,
  },
  { key: "priority", label: "Priority", type: "choice", section: "qualification", options: PRIORITIES },
  {
    key: "budgetRange",
    label: "Budget range",
    type: "choice",
    section: "commercial",
    options: BUDGET_RANGES,
  },
  {
    key: "estimatedProjectValue",
    label: "Estimated project value",
    type: "text",
    section: "commercial",
    hint: "e.g. ₹75,000",
  },
  {
    key: "expectedTimeline",
    label: "Expected timeline",
    type: "text",
    section: "commercial",
    hint: "e.g. 4-6 weeks",
  },
  { key: "followUpDate", label: "Follow-up date", type: "date", section: "contact", locked: true },
  {
    key: "phone",
    label: "Phone",
    type: "phone",
    section: "contact",
    hint: "Phone number",
    locked: true,
    addOnly: true,
  },
  {
    key: "email",
    label: "Email",
    type: "email",
    section: "contact",
    hint: "name@company.com",
    addOnly: true,
  },
  {
    key: "alternatePhone",
    label: "Alternate phone",
    type: "phone",
    section: "contact",
    hint: "Second phone number",
  },
  {
    key: "designation",
    label: "Designation",
    type: "text",
    section: "contact",
    hint: "e.g. Operations Manager",
  },
  {
    key: "industry",
    label: "Industry",
    type: "text",
    section: "contact",
    hint: "e.g. Pharma, Manufacturing",
  },
  {
    key: "source",
    label: "Source",
    type: "text",
    section: "contact",
    hint: "e.g. Facebook, referral, walk-in",
    addOnly: true,
  },
  { key: "tags", label: "Tags", type: "text", section: "contact", hint: "comma separated, e.g. hot, budget" },
  {
    key: "gbpLink",
    label: "GBP link",
    type: "link",
    section: "contact",
    hint: "https://g.page/…",
    addOnly: true,
    agency: true,
  },
  {
    key: "websiteStatus",
    label: "Website status",
    type: "choice",
    section: "online",
    options: WEBSITE_STATUS,
    agency: true,
  },
  {
    key: "websiteUrl",
    label: "Website URL",
    type: "text",
    section: "online",
    hint: "company.com",
    agency: true,
  },
  {
    key: "websiteQuality",
    label: "Website quality",
    type: "choice",
    section: "online",
    options: WEBSITE_QUALITY,
    agency: true,
  },
  {
    key: "googlePresence",
    label: "Google presence",
    type: "choice",
    section: "online",
    options: GOOGLE_PRESENCE,
    agency: true,
  },
  {
    key: "socialPresence",
    label: "Social presence",
    type: "choice",
    section: "online",
    options: SOCIAL_PRESENCE,
    agency: true,
  },
  {
    key: "servicesRequired",
    label: "Services required",
    type: "multi_choice",
    section: "services",
    options: SERVICES,
    agency: true,
  },
  {
    key: "otherServiceDescription",
    label: "Other service description",
    type: "text",
    section: "services",
    hint: "Describe the service",
    agency: true,
    showWhen: { field: "servicesRequired", value: "Other" },
  },
  {
    key: "qualificationNotes",
    label: "Qualification notes",
    type: "long_text",
    section: "notes",
    hint: "What makes this lead a good fit?",
  },
  {
    key: "requirementNotes",
    label: "Requirement notes",
    type: "long_text",
    section: "notes",
    hint: "What does the client need?",
  },
  {
    key: "internalNotes",
    label: "Internal notes",
    type: "long_text",
    section: "notes",
    hint: "Context for your team",
  },
];
export const CASE_BUILT_INS: BuiltIn[] = [
  {
    key: "reference",
    label: "Bank reference",
    type: "text",
    section: "case",
    hint: "The bank's own case number",
  },
  {
    key: "loanAccount",
    label: "Loan account",
    type: "text",
    section: "case",
    hint: "Shown as ••••1234 in lists",
  },
  {
    key: "loanCategory",
    label: "Loan category",
    type: "choice",
    section: "case",
    options: [
      "Home loan",
      "Vehicle loan",
      "Personal loan",
      "Business loan",
      "Gold loan",
      "Agriculture loan",
      "Credit card",
      "Other",
    ],
  },
  { key: "priority", label: "Priority", type: "choice", section: "case", options: PRIORITIES },
  { key: "amountDue", label: "Amount due", type: "money", section: "case" },
  { key: "bankBranch", label: "Bank branch", type: "text", section: "case" },
  {
    key: "mandateRef",
    label: "Authorisation letter no.",
    type: "text",
    section: "case",
    hint: "The bank's letter allowing these visits",
  },
  { key: "phone", label: "Phone", type: "phone", section: "borrower", locked: true },
  { key: "alternatePhone", label: "Alternate phone", type: "phone", section: "borrower" },
  {
    key: "address",
    label: "Address",
    type: "text",
    section: "borrower",
    hint: "House, street, landmark",
    locked: true,
  },
  { key: "area", label: "District / area", type: "text", section: "borrower" },
  { key: "alternateAddress", label: "Alternate address", type: "text", section: "borrower" },
  { key: "guarantorName", label: "Guarantor name", type: "text", section: "borrower" },
  { key: "guarantorPhone", label: "Guarantor phone", type: "phone", section: "borrower" },
  {
    key: "instructions",
    label: "Instructions",
    type: "long_text",
    section: "notes",
    hint: "What the field executive should know",
  },
];
export const TASK_BUILT_INS: BuiltIn[] = [
  {
    key: "priority",
    label: "Priority",
    type: "choice",
    section: "task",
    hint: "The first option is the most urgent.",
    options: TASK_PRIORITIES,
  },
  { key: "startDate", label: "Start", type: "date", section: "task", later: true },
  { key: "dueDate", label: "Due", type: "date", section: "task", locked: true },
  { key: "repeat", label: "Repeats", type: "text", section: "task", later: true },
  { key: "estimate", label: "Estimate", type: "text", section: "task", hint: "e.g. 2h 30m", later: true },
  { key: "tags", label: "Tags", type: "text", section: "task", later: true },
  {
    key: "description",
    label: "Description",
    type: "long_text",
    section: "task",
    hint: "Add a description. Drop or paste images and files to attach them.",
  },
];
export const PROJECT_BUILT_INS: BuiltIn[] = [
  {
    key: "projectType",
    label: "Project type",
    type: "choice",
    section: "project",
    options: PROJECT_TYPES,
    required: true,
    typed: true,
  },
  {
    key: "deliverables",
    label: "Project deliverables",
    type: "multi_choice",
    section: "project",
    options: PROJECT_DELIVERABLES,
    typed: true,
    agency: true,
  },
  { key: "priority", label: "Priority", type: "choice", section: "project", options: PRIORITIES },
  { key: "startDate", label: "Start date", type: "date", section: "project" },
  { key: "targetDate", label: "Target date", type: "date", section: "project" },
  { key: "budget", label: "Budget (₹)", type: "money", section: "project", hint: "Optional" },
  {
    key: "description",
    label: "Scope / delivery notes",
    type: "long_text",
    section: "notes",
    hint: "What is being delivered, client expectations, exclusions and handover notes.",
  },
];
export const COMPANY_BUILT_INS: BuiltIn[] = [
  { key: "industry", label: "Industry", type: "text", section: "basics", hint: "e.g. Manufacturing" },
  { key: "email", label: "Company email", type: "email", section: "contact", hint: "name@company.com" },
  { key: "phone", label: "Company phone", type: "phone", section: "contact", hint: "Phone number" },
  {
    key: "alternatePhone",
    label: "Alternate phone",
    type: "phone",
    section: "contact",
    hint: "Second phone number",
  },
  { key: "website", label: "Website", type: "text", section: "contact", hint: "company.com" },
  {
    key: "gbpLink",
    label: "Google Business Profile link",
    type: "link",
    section: "contact",
    hint: "https://g.page/…",
    agency: true,
  },
  { key: "address", label: "Address", type: "long_text", section: "address", hint: "Street and building" },
  { key: "city", label: "City", type: "text", section: "address", hint: "City or town" },
  { key: "state", label: "State", type: "text", section: "address" },
  { key: "pincode", label: "Pincode", type: "text", section: "address", hint: "Postal code" },
  { key: "country", label: "Country", type: "text", section: "address", hint: "Country name" },
  {
    key: "billingAddress",
    label: "Billing address",
    type: "long_text",
    section: "billing",
    hint: "Address used on invoices",
  },
  { key: "gstin", label: "GSTIN", type: "text", section: "billing", hint: "15-character GSTIN" },
  { key: "pan", label: "PAN", type: "text", section: "billing", hint: "10-character PAN" },
  { key: "cin", label: "CIN", type: "text", section: "billing", hint: "Corporate identification number" },
  { key: "notes", label: "Notes", type: "long_text", section: "notes", hint: "Add a note" },
];
/** Built-in case fields kept with the borrower, so every case of the same person shares them. */
export const BORROWER_FIELDS = [
  "phone",
  "alternatePhone",
  "address",
  "area",
  "alternateAddress",
  "guarantorName",
  "guarantorPhone",
] as const;

const BUILT_INS: Record<RecordType, Map<string, BuiltIn>> = {
  lead: new Map(LEAD_BUILT_INS.map((b) => [b.key, b])),
  case: new Map(CASE_BUILT_INS.map((b) => [b.key, b])),
  task: new Map(TASK_BUILT_INS.map((b) => [b.key, b])),
  project: new Map(PROJECT_BUILT_INS.map((b) => [b.key, b])),
  company: new Map(COMPANY_BUILT_INS.map((b) => [b.key, b])),
};
export const builtIn = (type: RecordType, key: string) => BUILT_INS[type].get(key);

const stage = (key: string, tone: StageTone, kind: StageKind = "open", highlight = false): StageDef => ({
  key,
  label: key,
  kind,
  tone,
  next: null,
  restricted: false,
  highlight,
});

/** Options for companies that are not a web agency. */
const ELSEWHERE: Record<string, string[]> = {
  servicesRequired: ["Other"],
  projectType: ["Client project", "Internal project", "Other"],
  deliverables: [],
};

const fieldsFrom = (list: BuiltIn[], agency: boolean): FieldDef[] =>
  list.map((b) => ({
    key: b.key,
    label: b.label,
    type: b.type,
    section: b.section,
    hint: b.hint ?? "",
    required: Boolean(b.required),
    hidden: !agency && Boolean(b.agency),
    inList: false,
    // The services a web agency sells mean nothing elsewhere.
    options: options(agency ? (b.options ?? []) : (ELSEWHERE[b.key] ?? b.options ?? [])),
    builtIn: true,
  }));

/** How records are set up before a company changes anything. `agency`: the first company's own setup. */
export function defaultConfig(type: RecordType, agency: boolean): RecordConfig {
  return DEFAULTS[type](agency);
}
const DEFAULTS: Record<RecordType, (agency: boolean) => RecordConfig> = {
  lead: (agency) => leadDefaults(agency),
  case: () => caseConfig(),
  task: () => ({
    ...PLAIN,
    names: { one: "Task", many: "Tasks" },
    sections: [{ key: "task", label: "Details" }],
    fields: fieldsFrom(TASK_BUILT_INS, true),
    stages: [
      stage("To Do", "neutral"),
      stage("Planning", "violet"),
      stage("In Progress", "blue"),
      stage("At Risk", "danger"),
      stage("Update Required", "warning"),
      stage("On Hold", "orange"),
      stage("Complete", "success", "won"),
      stage("Unsuccessful", "danger", "lost"),
      stage("Cancelled", "neutral", "stopped"),
    ],
  }),
  project: (agency) => ({
    ...PLAIN,
    names: { one: "Project", many: "Projects" },
    sections: [
      { key: "project", label: "Project" },
      { key: "notes", label: "Notes" },
    ],
    fields: fieldsFrom(PROJECT_BUILT_INS, agency),
    stages: [
      stage("Planning", "violet"),
      stage("In Progress", "blue"),
      stage("On Hold", "neutral"),
      stage("Client Review", "orange"),
      stage("Completed", "success", "won"),
      stage("Cancelled", "danger", "stopped"),
    ],
  }),
  company: (agency) => ({
    ...PLAIN,
    names: { one: "Company", many: "Companies" },
    sections: [
      { key: "basics", label: "Basics" },
      { key: "contact", label: "Contact details" },
      { key: "address", label: "Address" },
      { key: "billing", label: "Billing and tax" },
      { key: "notes", label: "Notes" },
    ],
    fields: fieldsFrom(COMPANY_BUILT_INS, agency),
    stages: [stage("Prospect", "blue"), stage("Customer", "success"), stage("Inactive", "neutral")],
  }),
};
const PLAIN: Pick<RecordConfig, "followUpStage" | "lists"> = {
  followUpStage: null,
  lists: { lostReasons: [], callOutcomes: [], visitOutcomes: [], failReasons: [] },
};

function caseConfig(): RecordConfig {
  const managers = { restricted: true };
  return {
    names: { one: "Case", many: "Cases" },
    sections: [
      { key: "case", label: "Case" },
      { key: "borrower", label: "Borrower" },
      { key: "notes", label: "Notes" },
    ],
    fields: fieldsFrom(CASE_BUILT_INS, false),
    stages: [
      stage("New", "neutral", "open", true),
      stage("Verification Pending", "orange"),
      stage("Verified", "blue"),
      stage("Assigned", "blue"),
      stage("In Progress", "violet", "open", true),
      stage("Follow-up Required", "warning", "open", true),
      { ...stage("On Hold", "neutral"), ...managers },
      { ...stage("Resolved", "success", "won"), ...managers },
      { ...stage("Closed", "neutral", "lost"), ...managers },
    ],
    followUpStage: "Follow-up Required",
    lists: {
      lostReasons: options([
        "Paid in full",
        "Settled with the bank",
        "Returned to the bank",
        "Borrower cannot be traced",
        "Other",
      ]),
      callOutcomes: [],
      visitOutcomes: options([
        "Borrower Contacted",
        "Address Changed",
        "Borrower Requested Callback",
        "Meeting Rescheduled",
        "Payment Commitment Recorded",
        "Payment Reported",
        "Other",
      ]),
      failReasons: options([
        "Borrower unavailable",
        "Address not found",
        "Could not get in",
        "Borrower asked for another time",
        "Safety concern",
        "Other",
      ]),
    },
  };
}

function leadDefaults(agency: boolean): RecordConfig {
  return {
    names: { one: "Lead", many: "Leads" },
    sections: [
      { key: "qualification", label: "Qualification" },
      { key: "commercial", label: "Commercial" },
      { key: "contact", label: "Follow-up and contact" },
      { key: "online", label: "Online presence" },
      { key: "services", label: "Services required" },
      { key: "notes", label: "Notes" },
    ],
    fields: fieldsFrom(LEAD_BUILT_INS, agency),
    stages: [
      stage("New", "neutral"),
      stage("Attempted", "neutral"),
      stage("Contacted", "blue"),
      stage("Follow Up", "warning"),
      stage("Interested", "danger", "open", true),
      stage("Qualified", "danger", "open", true),
      stage("Proposal Sent", "violet"),
      stage("Negotiation", "orange"),
      stage("Won", "success", "won", true),
      stage("Lost", "neutral", "lost"),
    ],
    followUpStage: "Follow Up",
    lists: {
      lostReasons: options(LOST_REASONS),
      callOutcomes: options(CALL_OUTCOMES),
      visitOutcomes: [],
      failReasons: [],
    },
  };
}

/** A saved setup, with built-in fields added by a later release (hidden until someone wants them). */
export function withNewBuiltIns(type: RecordType, saved: RecordConfig, agency: boolean): RecordConfig {
  const have = new Set(saved.fields.map((f) => f.key));
  const fresh = defaultConfig(type, agency);
  const added = fresh.fields.filter((f) => !have.has(f.key));
  const lists = { ...fresh.lists, ...saved.lists };
  if (!added.length) return { ...saved, lists };
  const fallback = saved.sections[0]!.key;
  const known = new Set(saved.sections.map((s) => s.key));
  return {
    ...saved,
    lists,
    fields: [
      ...saved.fields,
      ...added.map((f) => ({ ...f, hidden: true, section: known.has(f.section) ? f.section : fallback })),
    ],
  };
}

// ---------- reading a setup ----------

export const findField = (c: RecordConfig, key: string) => c.fields.find((f) => f.key === key);
export const isShown = (c: RecordConfig, key: string) => findField(c, key)?.hidden === false;
export const customFields = (c: RecordConfig) => c.fields.filter((f) => !f.builtIn);
export const findStage = (c: RecordConfig, key: string) => c.stages.find((s) => s.key === key);
export const stageLabel = (c: RecordConfig, key: string) => findStage(c, key)?.label ?? key;
export const stagesOf = (c: RecordConfig, ...kinds: StageKind[]) =>
  c.stages.filter((s) => kinds.includes(s.kind)).map((s) => s.key);
/** Finished stages: nothing is due or overdue in them. */
export const closedStages = (c: RecordConfig) => stagesOf(c, "won", "lost", "stopped");
/** How a task or project in this stage ended, as kept in its `closedAs`; null while it is open. */
export const closedAs = (c: RecordConfig, key: string): ClosedAs | null => {
  const kind = findStage(c, key)?.kind ?? "open";
  return kind === "open" ? null : kind;
};
export type ClosedAs = Exclude<StageKind, "open">;
/** The first stage of a kind: where the app itself puts a record. */
export const stageFor = (c: RecordConfig, kind: StageKind) =>
  c.stages.find((s) => s.kind === kind)?.key ?? firstStage(c);
export const isFinished = (r: { closedAs: string | null }) => r.closedAs !== null;
export const isClosed = (c: RecordConfig, key: string) => closedStages(c).includes(key);
/** New records start in the first stage. */
export const firstStage = (c: RecordConfig) => c.stages[0]!.key;
export const optionLabel = (list: Option[], key: string | null | undefined) =>
  list.find((o) => o.key === key)?.label ?? key ?? "";

/**
 * What a visit's outcome is about, so its form asks for that and nothing else. By key, which stays when a
 * company renames an outcome; one of its own adding asks nothing in particular.
 */
export type OutcomeAsk = "paid" | "promise" | "followUp";
const OUTCOME_ASKS: Record<string, OutcomeAsk> = {
  "Payment Reported": "paid",
  "Payment Commitment Recorded": "promise",
  "Borrower Requested Callback": "followUp",
  "Meeting Rescheduled": "followUp",
};
export const outcomeAsks = (key: string | null | undefined): OutcomeAsk | null =>
  (key && Object.hasOwn(OUTCOME_ASKS, key) && OUTCOME_ASKS[key]) || null;

/**
 * Where a case's money stands: what is due, verified, reported and not yet verified, and promised and
 * still open. Rejected and withdrawn rows count nowhere. `left` is null when nothing due is recorded.
 */
export function caseMoney(
  due: number | null,
  rows: ReadonlyArray<{ kind: string; status: string; amount: number }>,
) {
  const sum = (kind: string, status: string) =>
    rows.filter((r) => r.kind === kind && r.status === status).reduce((n, r) => n + r.amount, 0);
  const verified = sum("reported", "verified");
  return {
    due,
    verified,
    waiting: sum("reported", "unverified"),
    promised: sum("promise", "open"),
    left: due === null ? null : Math.max(0, Math.round((due - verified) * 100) / 100),
  };
}

/** How much of what is due a reported payment was. Older ones don't say. */
export const PAID_EXTENTS = { full: "Full payment", partial: "Partial payment" } as const;
export type PaidExtent = keyof typeof PAID_EXTENTS;

/** The options to offer: those in use, plus the one the record already has. */
export const offered = (list: Option[], current: string | null | undefined) => {
  const out = list.filter((o) => !o.off || o.key === current).map((o) => ({ value: o.key, label: o.label }));
  if (current && !list.some((o) => o.key === current)) out.push({ value: current, label: current });
  return out;
};

/**
 * Why a record may not go from one stage to another, or null when it may. The Manager level can make
 * any move, so a mistake can always be put right.
 */
export function moveProblem(
  c: RecordConfig,
  from: string,
  to: string,
  who: { manager: boolean; oversees: boolean },
): string | null {
  const target = findStage(c, to);
  if (!target) return "Choose a valid stage.";
  if (from === to || who.manager) return null;
  if (target.restricted && !who.oversees) return `Only a manager can move this to ${target.label}.`;
  const next = findStage(c, from)?.next;
  if (next && !next.includes(to))
    return `From ${stageLabel(c, from)}, this can go to ${next.map((k) => stageLabel(c, k)).join(" or ") || "no other stage"}.`;
  return null;
}

/** The stages to offer, the current one included. */
export const movesFrom = (c: RecordConfig, from: string, who: { manager: boolean; oversees: boolean }) =>
  c.stages.filter((s) => s.key === from || moveProblem(c, from, s.key, who) === null);

// ---------- values ----------

/** An uploaded file: its id, and its name for showing. */
export type FileValue = { id: number; name: string };
export type FieldValue = string | number | boolean | string[] | FileValue | null;
export type CustomValues = Record<string, FieldValue>;

export const isBlank = (v: unknown) =>
  v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/** Is the field asked for, given the record's other values? */
export function applies(type: RecordType, f: FieldDef, read: (key: string) => unknown) {
  if (f.hidden) return false;
  const when = f.builtIn ? builtIn(type, f.key)?.showWhen : undefined;
  if (!when) return true;
  const value = read(when.field);
  return Array.isArray(value) ? value.includes(when.value) : value === when.value;
}

/** Required fields left empty, as messages by field key. Used by the form and again by the server. */
export function missingFields(
  type: RecordType,
  c: RecordConfig,
  read: (key: string) => unknown,
  adding: boolean,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of c.fields) {
    if (!f.required || !applies(type, f, read)) continue;
    if (!adding && builtIn(type, f.key)?.addOnly) continue;
    if (isBlank(read(f.key))) out[f.key] = `${f.label} is required.`;
  }
  return out;
}

const TEXT_MAX: Partial<Record<FieldType, number>> = { long_text: 10_000, link: 1000 };

/**
 * Turns what was typed, or read from a spreadsheet, into the value to store. Blank becomes null.
 * `existing` is the record's present value: an option no longer offered may stay, not be chosen anew.
 */
export function cleanValue(
  f: Pick<FieldDef, "type" | "label" | "options">,
  raw: unknown,
  existing: unknown = null,
): { value: FieldValue } | { problem: string } {
  const problem = (message: string) => ({ problem: `${f.label}: ${message}` });
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (isBlank(text)) return { value: null };
  /** By key, or by label for spreadsheets. */
  const pick = (v: unknown, had: (key: string) => boolean) => {
    const s = String(v).trim();
    const o =
      f.options.find((x) => x.key === s) ??
      f.options.find((x) => !x.off && x.label.toLowerCase() === s.toLowerCase());
    if (o && (!o.off || had(o.key))) return o.key;
    return had(s) ? s : null;
  };
  switch (f.type) {
    case "number":
    case "money": {
      const n = typeof text === "number" ? text : Number(String(text).replace(/[₹,\s]/g, ""));
      if (!Number.isFinite(n) || Math.abs(n) >= 1e15) return problem("enter a number.");
      if (f.type === "money" && n < 0) return problem("enter 0 or more.");
      return { value: f.type === "money" ? Math.round(n * 100) / 100 : n };
    }
    case "phone": {
      const s = String(text);
      // An old value saved before this check stays as it is, so it never blocks an unrelated edit.
      if (typeof existing === "string" && s === existing.trim()) return { value: s };
      const digits = s.replace(/\D/g, "").length;
      if (!/^[\d\s+\-()./]+$/.test(s) || digits < 7 || digits > 15) return problem("enter a phone number.");
      return { value: s };
    }
    case "date":
      return typeof text === "string" && isIsoDate(text) ? { value: text } : problem("enter a valid date.");
    case "yes_no": {
      if (typeof text === "boolean") return { value: text };
      const s = String(text).toLowerCase();
      if (["yes", "y", "true", "1"].includes(s)) return { value: true };
      if (["no", "n", "false", "0"].includes(s)) return { value: false };
      return problem("answer yes or no.");
    }
    case "choice": {
      const key = pick(text, (k) => k === existing);
      return key === null ? problem("choose one from the list.") : { value: key };
    }
    case "multi_choice": {
      const list = Array.isArray(text) ? text : String(text).split(/[,;]/);
      const had = (k: string) => Array.isArray(existing) && existing.includes(k);
      const keys = list
        .filter((v) => !isBlank(typeof v === "string" ? v.trim() : v))
        .map((v) => pick(v, had));
      if (keys.some((k) => k === null)) return problem("choose from the list.");
      const chosen = [...new Set(keys as string[])];
      return { value: chosen.length ? chosen : null };
    }
    case "person": {
      const n = Number(text);
      return Number.isInteger(n) && n > 0 ? { value: n } : problem("choose a colleague.");
    }
    case "file": {
      const id = Number((text as Partial<FileValue>).id);
      // The server checks whose file it is and puts in its real name.
      return Number.isInteger(id) && id > 0
        ? { value: { id, name: String((text as FileValue).name ?? "").slice(0, 200) } }
        : problem("choose the file again.");
    }
    case "email": {
      const s = String(text);
      return /^[^\s@]+@[^\s@]+$/.test(s) && s.length <= 300 ? { value: s } : problem("enter a valid email.");
    }
    case "link": {
      const s = String(text);
      const url = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
      // Only web addresses: a javascript: link would run in a colleague's browser.
      if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url) || url.length > TEXT_MAX.link!)
        return problem("enter a web address.");
      return { value: url };
    }
    default: {
      const s = String(text);
      const max = TEXT_MAX[f.type] ?? 500;
      return s.length <= max ? { value: s } : problem(`use at most ${max} characters.`);
    }
  }
}

/** A value as people read it. `person` names a colleague by id. */
export function showValue(
  f: Pick<FieldDef, "type" | "options">,
  value: unknown,
  person: (id: number) => string | undefined = () => undefined,
): string {
  if (isBlank(value)) return "";
  if (f.type === "yes_no") return value ? "Yes" : "No";
  if (f.type === "choice") return optionLabel(f.options, String(value));
  if (f.type === "multi_choice")
    return (Array.isArray(value) ? value : [value]).map((v) => optionLabel(f.options, String(v))).join(", ");
  if (f.type === "file") return (value as FileValue).name;
  if (f.type === "person") return person(Number(value)) ?? "Former colleague";
  if (f.type === "money") return `₹${Number(value).toLocaleString("en-IN")}`;
  if (f.type === "number") return Number(value).toLocaleString("en-IN");
  return String(value);
}

// ---------- cases ----------

export const caseNumber = (id: number) => `C-${String(id).padStart(6, "0")}`;

/** "••••1234": enough to tell accounts apart. Short values are hidden whole. */
export function maskAccount(value: string | null | undefined) {
  const v = (value ?? "").trim();
  return v && `••••${v.length > 6 ? v.slice(-4) : ""}`;
}

export type VisitRules = {
  /** When borrowers may be contacted, IST "HH:MM". Outside it a visit needs a reason. */
  windowFrom: string;
  windowTo: string;
  /** Further than this from the borrower's saved place is a mismatch. */
  mismatchMetres: number;
  /** Days before the first visit that the borrower must have been told about the agency; 0: not checked. */
  noticeDays: number;
  /** Ask for a photo before a visit is submitted. Without one the person says why. */
  photo: boolean;
  /** When follow-up and visit reminders go out, IST "HH:MM". */
  remindAt: string;
  /** Also remind this many days before a follow-up is due; 0: only on the day. */
  remindDaysBefore: number;
};
/** The most photos one visit keeps. */
export const MAX_VISIT_PHOTOS = 6;
export const DEFAULT_VISIT_RULES: VisitRules = {
  windowFrom: "08:00",
  windowTo: "19:00",
  mismatchMetres: 200,
  noticeDays: 0,
  photo: false,
  remindAt: "09:00",
  remindDaysBefore: 0,
};
/** A reading vaguer than this says little about where someone is. */
export const WEAK_GPS_METRES = 100;

/** How a fetched location compares with the borrower's saved place. A signal to look at, never proof. */
export const PLACE_CHECKS = {
  match: "At the address",
  far: "Away from the address",
  weak: "Weak GPS",
  no_pin: "Address has no saved place yet",
  none: "No location",
} as const;
export type PlaceCheck = keyof typeof PLACE_CHECKS;

/** Metres between two points on the ground (haversine). */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export function checkPlace(
  fix: { lat: number; lng: number; accuracy: number } | null,
  pin: { lat: number; lng: number } | null,
  limit: number,
): { check: PlaceCheck; metres: number | null } {
  if (!fix) return { check: "none", metres: null };
  const metres = pin && metresBetween(fix, pin);
  if (fix.accuracy > WEAK_GPS_METRES) return { check: "weak", metres };
  if (metres === null) return { check: "no_pin", metres };
  // The reading may be off by its own accuracy, so that much is given away.
  return { check: metres - fix.accuracy > limit ? "far" : "match", metres };
}

export const metresLabel = (m: number) =>
  m < 1000 ? `${m} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;
