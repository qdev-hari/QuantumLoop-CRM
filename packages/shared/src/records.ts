// What a company can change about a kind of record: its name, fields, dropdown lists and stages.
//
// Built-in fields are database columns that other parts of the app rely on, so they can be renamed,
// required or hidden but never deleted or given another type. Fields a company adds are kept together
// in the record's `custom` column. Stages and options have a fixed key that records store and a label
// people see, so renaming one never touches a record. A stage's `kind` is what the app acts on.
import {
  BUDGET_RANGES,
  CALL_OUTCOMES,
  DECISION_MAKER_OPTIONS,
  GOOGLE_PRESENCE,
  INTEREST_LEVELS,
  LOST_REASONS,
  PRIORITIES,
  SERVICES,
  SOCIAL_PRESENCE,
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
  lists: { lostReasons: Option[]; callOutcomes: Option[] };
};

export const RECORD_TYPES = ["lead"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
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
const BUILT_INS: Record<RecordType, Map<string, BuiltIn>> = {
  lead: new Map(LEAD_BUILT_INS.map((b) => [b.key, b])),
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

/** How leads are set up before a company changes anything. `agency`: the first company's own setup. */
export function defaultConfig(_type: RecordType, agency: boolean): RecordConfig {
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
    fields: LEAD_BUILT_INS.map((b) => ({
      key: b.key,
      label: b.label,
      type: b.type,
      section: b.section,
      hint: b.hint ?? "",
      required: false,
      hidden: !agency && Boolean(b.agency),
      inList: false,
      // The services a web agency sells mean nothing elsewhere.
      options: options(b.key === "servicesRequired" && !agency ? ["Other"] : (b.options ?? [])),
      builtIn: true,
    })),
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
    lists: { lostReasons: options(LOST_REASONS), callOutcomes: options(CALL_OUTCOMES) },
  };
}

/** A saved setup, with built-in fields added by a later release (hidden until someone wants them). */
export function withNewBuiltIns(type: RecordType, saved: RecordConfig, agency: boolean): RecordConfig {
  const have = new Set(saved.fields.map((f) => f.key));
  const added = defaultConfig(type, agency).fields.filter((f) => !have.has(f.key));
  if (!added.length) return saved;
  const fallback = saved.sections[0]!.key;
  const known = new Set(saved.sections.map((s) => s.key));
  return {
    ...saved,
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
export const closedStages = (c: RecordConfig) => stagesOf(c, "won", "lost");
export const isClosed = (c: RecordConfig, key: string) => closedStages(c).includes(key);
/** New records start in the first stage. */
export const firstStage = (c: RecordConfig) => c.stages[0]!.key;
export const optionLabel = (list: Option[], key: string | null | undefined) =>
  list.find((o) => o.key === key)?.label ?? key ?? "";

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

export type FieldValue = string | number | boolean | string[] | null;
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
      return { value: f.type === "money" ? Math.round(n * 100) / 100 : n };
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
  if (f.type === "person") return person(Number(value)) ?? "Former colleague";
  if (f.type === "money") return `₹${Number(value).toLocaleString("en-IN")}`;
  if (f.type === "number") return Number(value).toLocaleString("en-IN");
  return String(value);
}
