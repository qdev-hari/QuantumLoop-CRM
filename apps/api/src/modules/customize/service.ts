// Loads and saves how this company has set up its records (packages/shared/src/records.ts).
import {
  applies,
  builtIn,
  type CustomValues,
  cleanValue,
  closedAs,
  closedStages,
  customFields,
  defaultConfig,
  FIELD_TYPES,
  type FieldDef,
  type FieldType,
  type FileValue,
  firstStage,
  hasOptions,
  isBlank,
  MAX_HIGHLIGHTS,
  type Option,
  RECORD_INFO,
  type RecordConfig,
  type RecordType,
  STAGE_KINDS,
  STAGE_TONES,
  type StageKind,
  type StageTone,
  withNewBuiltIns,
} from "@crm/shared/records";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "../../db/client";
import { cases, companies, leads, projects, recordSettings, users, workTasks } from "../../db/schema";
import { changesIn, logActivity } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { badRequest, conflict } from "../../lib/errors";
import { broadcast } from "../../lib/realtime";
import { countInt } from "../../lib/sqlx";
import { afterCommit, transaction } from "../../lib/tx";
import { currentTenant } from "../../tenancy/context";
import { dropFilesOfFields, fileValue } from "../files/service";

/** The table each kind of record lives in. */
const TABLES = {
  lead: { table: leads, stage: leads.stage },
  case: { table: cases, stage: cases.stage },
  task: { table: workTasks, stage: workTasks.status },
  project: { table: projects, stage: projects.status },
  company: { table: companies, stage: companies.status },
} as const;

export async function loadConfig(type: RecordType, reader: Tx = db) {
  const agency = currentTenant().isPrimary;
  const [row] = await reader.select().from(recordSettings).where(eq(recordSettings.type, type));
  return row
    ? { version: row.version, config: withNewBuiltIns(type, row.config, agency) }
    : { version: 0, config: defaultConfig(type, agency) };
}
export const leadConfig = async (reader: Tx = db) => (await loadConfig("lead", reader)).config;
export const caseConfig = async (reader: Tx = db) => (await loadConfig("case", reader)).config;
export const taskConfig = async (reader: Tx = db) => (await loadConfig("task", reader)).config;
export const projectConfig = async (reader: Tx = db) => (await loadConfig("project", reader)).config;
export const companyConfig = async (reader: Tx = db) => (await loadConfig("company", reader)).config;
/** The status of a company made along the way, by adding a lead or importing a list. */
export const newCompanyStatus = async (reader: Tx = db) => firstStage(await companyConfig(reader));

// ---------- saving ----------

const label = (what: string, max = 60) =>
  z.string().trim().min(1, `${what} needs a name.`).max(max, `${what}: use at most ${max} characters.`);
const key = z.string().max(120);
const option = z.object({ key, label: label("Every option", 100), off: z.boolean().optional() });
const optionList = z.array(option).max(300, "Use at most 300 options.");
const keysOf = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...Array<keyof T & string>];

export const configInput = z.object({
  names: z.object({ one: label("The record", 30), many: label("The list", 30) }),
  sections: z
    .array(z.object({ key, label: label("Every section") }))
    .min(1)
    .max(30),
  fields: z
    .array(
      z.object({
        key,
        label: label("Every field"),
        type: z.enum(keysOf(FIELD_TYPES)),
        section: key,
        hint: z.string().trim().max(200).default(""),
        required: z.boolean(),
        hidden: z.boolean(),
        inList: z.boolean(),
        options: optionList,
      }),
    )
    .max(150, "Use at most 150 fields."),
  stages: z
    .array(
      z.object({
        key,
        label: label("Every stage", 40),
        kind: z.enum(keysOf(STAGE_KINDS)),
        tone: z.enum(STAGE_TONES),
        next: z.array(key).nullable(),
        restricted: z.boolean(),
        highlight: z.boolean(),
      }),
    )
    .min(1, "Keep at least one stage.")
    .max(40, "Use at most 40 stages."),
  followUpStage: key.nullable(),
  lists: z.object({
    lostReasons: optionList.default([]),
    callOutcomes: optionList.default([]),
    visitOutcomes: optionList.default([]),
    failReasons: optionList.default([]),
  }),
});
export type ConfigInput = z.infer<typeof configInput>;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
function unique(items: Array<{ label: string }>, what: string) {
  for (const [i, a] of items.entries())
    if (items.some((b, j) => j > i && same(a.label, b.label)))
      throw badRequest(`Two ${what} are both called "${a.label}".`);
}

/** A key for something new: its name, so records read well in the database, made unique. */
function freshKey(name: string, taken: Set<string>) {
  let out = name.slice(0, 80);
  for (let n = 2; taken.has(out); n++) out = `${name.slice(0, 80)} ${n}`;
  taken.add(out);
  return out;
}
const isNew = (k: string) => k === "" || k.startsWith("new:");

/** Options left out are kept switched off, so records that use one still show its name. */
function mergeOptions(old: Option[], input: Option[], what: string): Option[] {
  unique(
    input.filter((o) => !o.off),
    what,
  );
  const known = new Map(old.map((o) => [o.key, o]));
  const taken = new Set(known.keys());
  const out = input.map((o): Option => {
    if (isNew(o.key)) {
      // Adding back something once removed picks up the same one again.
      const back = old.find((x) => same(x.label, o.label) && !input.some((i) => i.key === x.key));
      return { key: back?.key ?? freshKey(o.label, taken), label: o.label };
    }
    if (!known.has(o.key)) throw badRequest(`The option "${o.label}" is not one of yours. Reload the page.`);
    return { key: o.key, label: o.label, ...(o.off ? { off: true } : {}) };
  });
  const kept = new Set(out.map((o) => o.key));
  return [...out, ...old.filter((o) => !kept.has(o.key)).map((o) => ({ ...o, off: true }))];
}

/** Checks a setup someone sends against the present one, and gives new things their keys. */
export function applyInput(type: RecordType, old: RecordConfig, input: ConfigInput) {
  // Sections
  unique(input.sections, "sections");
  const sectionKeys = new Map<string, string>();
  const sectionTaken = new Set(old.sections.map((s) => s.key));
  const sections = input.sections.map((s) => {
    const k = isNew(s.key) || !sectionTaken.has(s.key) ? freshKey(s.label, sectionTaken) : s.key;
    sectionKeys.set(s.key, k);
    return { key: k, label: s.label };
  });

  // Fields
  const oldFields = new Map(old.fields.map((f) => [f.key, f]));
  const fieldTaken = new Set(oldFields.keys());
  unique(
    input.fields.filter((f) => !f.hidden),
    "fields",
  );
  const fields = input.fields.map((f): FieldDef => {
    const section = sectionKeys.get(f.section);
    if (!section) throw badRequest(`Choose a section for "${f.label}".`);
    const before = isNew(f.key) ? undefined : oldFields.get(f.key);
    if (!isNew(f.key) && !before) throw badRequest(`"${f.label}" is no longer there. Reload the page.`);
    if (before && before.type !== f.type)
      throw badRequest(`The type of "${f.label}" can't be changed. Add a new field instead.`);
    if (before?.builtIn && builtIn(type, f.key)?.locked && f.hidden)
      throw badRequest(`"${f.label}" is needed by the app, so it can't be hidden.`);
    const list = hasOptions(f.type)
      ? mergeOptions(before?.options ?? [], f.options, `options of "${f.label}"`)
      : [];
    if (hasOptions(f.type) && !f.hidden && !list.some((o) => !o.off))
      throw badRequest(`Add at least one option to "${f.label}".`);
    return {
      key: before?.key ?? `c_${freshKey(f.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_"), fieldTaken)}`,
      label: f.label,
      type: f.type as FieldType,
      section,
      hint: f.hint,
      required: f.required && !f.hidden && !(before?.builtIn && builtIn(type, f.key)?.later),
      hidden: f.hidden,
      inList: f.inList && !f.hidden,
      options: list,
      builtIn: before?.builtIn ?? false,
    };
  });
  const sent = new Set(fields.map((f) => f.key));
  if (sent.size !== fields.length) throw badRequest("A field was sent twice. Reload the page.");
  for (const f of old.fields)
    if (f.builtIn && !sent.has(f.key)) throw badRequest(`"${f.label}" can be hidden, not deleted.`);

  // Stages
  unique(input.stages, "stages");
  const oldStages = new Map(old.stages.map((s) => [s.key, s]));
  const stageTaken = new Set(oldStages.keys());
  const stageKeys = new Map<string, string>();
  for (const s of input.stages) {
    if (!isNew(s.key) && !oldStages.has(s.key))
      throw badRequest(`The stage "${s.label}" is no longer there. Reload the page.`);
    if (stageKeys.has(s.key)) throw badRequest("A stage was sent twice. Reload the page.");
    stageKeys.set(s.key, isNew(s.key) ? freshKey(s.label, stageTaken) : s.key);
  }
  const stageKey = (k: string) => {
    const found = stageKeys.get(k);
    if (!found) throw badRequest("A stage refers to one that no longer exists.");
    return found;
  };
  if (input.stages[0]!.kind !== "open")
    throw badRequest("The first stage is where new records start, so it can't be a finished one.");
  const info = RECORD_INFO[type];
  for (const s of input.stages) if (!info.kinds[s.kind]) throw badRequest(`Choose what "${s.label}" means.`);
  for (const kind of info.needs)
    if (!input.stages.some((s) => s.kind === kind))
      throw badRequest(`Keep at least one status that means "${info.kinds[kind]}". The app needs it.`);
  if (input.stages.filter((s) => s.highlight).length > MAX_HIGHLIGHTS)
    throw badRequest(`Show at most ${MAX_HIGHLIGHTS} stages on the dashboard.`);
  const stages = input.stages.map((s) => ({
    key: stageKey(s.key),
    label: s.label,
    kind: s.kind as StageKind,
    tone: s.tone as StageTone,
    next: s.next?.filter((k) => stageKeys.has(k) && k !== s.key).map(stageKey) ?? null,
    restricted: s.restricted,
    highlight: s.highlight,
  }));

  const config: RecordConfig = {
    names: input.names,
    sections,
    fields,
    stages,
    followUpStage: input.followUpStage === null ? null : stageKey(input.followUpStage),
    lists: {
      lostReasons: mergeOptions(old.lists.lostReasons, input.lists.lostReasons, "lost reasons"),
      callOutcomes: mergeOptions(old.lists.callOutcomes, input.lists.callOutcomes, "call outcomes"),
      visitOutcomes: mergeOptions(old.lists.visitOutcomes, input.lists.visitOutcomes, "visit outcomes"),
      failReasons: mergeOptions(old.lists.failReasons, input.lists.failReasons, "reasons a visit failed"),
    },
  };
  return {
    config,
    stageKey,
    removedStages: old.stages.filter((s) => !stages.some((x) => x.key === s.key)),
    removedFields: old.fields.filter((f) => !sent.has(f.key)),
  };
}

/** Short lines for the activity log: what is different, in words. */
function describe(old: RecordConfig, now: RecordConfig) {
  const names = (list: Array<{ label: string; off?: boolean }>) =>
    list
      .filter((x) => !x.off)
      .map((x) => x.label)
      .join(", ");
  const field = (f: FieldDef) =>
    `${f.label}${f.hidden ? " (hidden)" : f.required ? " (required)" : ""}${f.options.length ? `: ${names(f.options)}` : ""}`;
  const flat = (c: RecordConfig) => ({
    name: `${c.names.one} / ${c.names.many}`,
    stages: c.stages
      .map((s) => {
        const to = s.next?.map((k) => c.stages.find((x) => x.key === k)?.label).join(" or ");
        return `${s.label}${s.restricted ? " (managers)" : ""}${to === undefined ? "" : ` → ${to || "nowhere"}`}`;
      })
      .join(", "),
    lostReasons: names(c.lists.lostReasons),
    callOutcomes: names(c.lists.callOutcomes),
    visitOutcomes: names(c.lists.visitOutcomes),
    failReasons: names(c.lists.failReasons),
    ...Object.fromEntries(c.fields.map((f) => [`Field ${f.key}`, field(f)])),
  });
  return changesIn(flat(old), {
    ...Object.fromEntries(Object.keys(flat(old)).map((k) => [k, null])),
    ...flat(now),
  });
}

/** Keeps `closed_as` in step when a status comes to mean something else. Also used after an import. */
export async function syncClosed(tx: Tx, type: RecordType, config: RecordConfig) {
  if (type !== "task" && type !== "project") return;
  const { table, stage } = TABLES[type];
  const cases = closedStages(config).map((k) => sql`WHEN ${k}::text THEN ${closedAs(config, k)}::text`);
  const now = cases.length ? sql`(CASE ${stage} ${sql.join(cases, sql` `)} END)` : sql`NULL::text`;
  const when =
    type === "task"
      ? sql`, completed_at = CASE WHEN ${now} IS NULL THEN NULL ELSE coalesce(completed_at, updated_at) END`
      : sql``;
  await tx.execute(
    sql`UPDATE ${table} SET closed_as = ${now}${when} WHERE closed_as IS DISTINCT FROM ${now}`,
  );
}

export async function saveConfig(
  me: CurrentUser,
  type: RecordType,
  body: { version: number; config: ConfigInput; moves: Record<string, string>; erase: string[] },
) {
  const { table, stage: column } = TABLES[type];
  return transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('record-settings'))`);
    const { version, config: old } = await loadConfig(type, tx);
    if (version !== body.version)
      throw conflict("Someone else changed this while you were editing. Reload the page and try again.");
    const { config, stageKey, removedStages, removedFields } = applyInput(type, old, body.config);

    // Records in a stage that is going away must be sent somewhere first.
    const inUse = removedStages.length
      ? await tx
          .select({ stage: sql<string>`${column}`, n: countInt() })
          .from(table)
          .where(
            inArray(
              column,
              removedStages.map((s) => s.key),
            ),
          )
          .groupBy(column)
      : [];
    const homeless = inUse.filter((r) => !body.moves[r.stage]);
    // Deleting a field erases what was typed into it, so that is agreed to field by field.
    const filled: Array<{ key: string; label: string; count: number }> = [];
    for (const f of removedFields) {
      if (body.erase.includes(f.key)) continue;
      const [row] = await tx.select({ n: countInt() }).from(table).where(sql`${table.custom} ? ${f.key}`);
      if (row!.n) filled.push({ key: f.key, label: f.label, count: row!.n });
    }
    if (homeless.length || filled.length)
      throw conflict("Some records still use what you are removing.", {
        stages: homeless.map((r) => ({
          key: r.stage,
          label: removedStages.find((s) => s.key === r.stage)!.label,
          count: r.n,
        })),
        fields: filled,
      });
    for (const r of inUse) {
      const to = stageKey(body.moves[r.stage]!);
      const target = config.stages.find((s) => s.key === to)!;
      if (target.kind === "lost")
        throw badRequest(`Records can't all be moved to ${target.label}: each needs its own reason.`);
      // Finishing a task or project tells people and may start the next one, so it is never a side effect.
      const was = removedStages.find((s) => s.key === r.stage)!;
      if (RECORD_INFO[type].needs.length && (was.kind === "open") !== (target.kind === "open"))
        throw badRequest(
          `${was.label} and ${target.label} mean different things. Choose one that is ${was.kind === "open" ? "not finished" : "also finished"}.`,
        );
      await tx.execute(
        sql`UPDATE ${table} SET ${sql.identifier(column.name)} = ${to} WHERE ${column} = ${r.stage}`,
      );
    }
    for (const f of removedFields)
      await tx.execute(
        sql`UPDATE ${table} SET custom = ${table.custom} - ${f.key}::text WHERE ${table.custom} ? ${f.key}`,
      );
    // Erasing a File field erases the files themselves, not only what pointed to them.
    await dropFilesOfFields(
      tx,
      type,
      removedFields.filter((f) => f.type === "file").map((f) => f.key),
    );
    await syncClosed(tx, type, config);

    const values = { config, version: version + 1, updatedAt: new Date(), updatedBy: me.id };
    await tx
      .insert(recordSettings)
      .values({ type, ...values })
      .onConflictDoUpdate({ target: recordSettings.type, set: values });
    const changes = describe(old, config);
    if (changes) {
      const notes = [
        ...inUse.map((r) => `${r.n} moved from ${removedStages.find((s) => s.key === r.stage)!.label}`),
        ...removedFields.map((f) => `${f.label} deleted`),
      ];
      await logActivity(tx, me, "Setup Changed", type, null, config.names.many, notes.join("; "), changes);
    }
    afterCommit(() =>
      broadcast({
        type: "invalidate",
        keys: [
          "customize",
          "leads",
          "lead",
          "cases",
          "tasks",
          "task",
          "projects",
          "companies",
          "company",
          "dashboard",
        ],
      }),
    );
    return { version: version + 1, config };
  });
}

// ---------- values of the fields a company added ----------

/**
 * The record's custom values after an edit. Hidden fields, and any left out of `input`, keep what they
 * had. Keys that are not fields of this company are ignored.
 */
export async function cleanCustom(
  tx: Tx,
  config: RecordConfig,
  input: Record<string, unknown> | undefined,
  existing: CustomValues = {},
  /** Who is saving, for files they have just uploaded. Spreadsheets have none. */
  files?: { me: Pick<CurrentUser, "id">; type: RecordType },
): Promise<CustomValues> {
  const out = { ...existing };
  if (!input) return out;
  for (const f of customFields(config)) {
    if (f.hidden || !(f.key in input)) continue;
    const had = existing[f.key] ?? null;
    const r = cleanValue(f, input[f.key], had);
    if ("problem" in r) throw badRequest(r.problem, { [f.key]: r.problem });
    if (r.value === null) delete out[f.key];
    else {
      if (f.type === "person" && r.value !== had) {
        const [person] = await tx
          .select({ gone: users.deactivatedAt })
          .from(users)
          .where(eq(users.id, r.value as number));
        if (!person || person.gone) {
          const message = `${f.label}: choose an active colleague.`;
          throw badRequest(message, { [f.key]: message });
        }
      }
      if (f.type === "file" && (r.value as FileValue).id !== (had as FileValue | null)?.id) {
        const file = files && (await fileValue(tx, files.me, files.type, (r.value as FileValue).id));
        if (!file) {
          const message = `${f.label}: upload the file again.`;
          throw badRequest(message, { [f.key]: message });
        }
        out[f.key] = file;
      } else out[f.key] = f.type === "file" ? had : r.value;
    }
  }
  return out;
}

/** Built-in dropdown and tick-several values, checked against this company's options. */
export function cleanBuiltIn(
  type: RecordType,
  config: RecordConfig,
  values: Record<string, unknown>,
  existing: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of config.fields) {
    if (!f.builtIn || !(f.key in values)) continue;
    const blank = f.type === "multi_choice" ? [] : "";
    // A hidden field keeps what it had, whatever is sent.
    if (f.hidden) {
      out[f.key] = existing?.[f.key] ?? blank;
      continue;
    }
    if (!applies(type, f, (k) => values[k])) {
      out[f.key] = blank;
      continue;
    }
    // Checked by the records themselves, which also take an option someone typed.
    if (builtIn(type, f.key)?.typed) {
      out[f.key] = values[f.key] ?? blank;
      continue;
    }
    if (f.type === "money" || f.type === "number" || f.type === "phone") {
      // A phone saved before it was checked may stay as it is.
      const r = cleanValue(f, values[f.key], existing?.[f.key]);
      if ("problem" in r) throw badRequest(r.problem, { [f.key]: r.problem });
      out[f.key] = f.type === "phone" ? (r.value ?? blank) : r.value;
      continue;
    }
    if (hasOptions(f.type) && !isBlank(values[f.key])) {
      const r = cleanValue(f, values[f.key], existing?.[f.key]);
      if ("problem" in r) {
        const message = `Choose a valid ${f.label.toLowerCase()}.`;
        throw badRequest(message, { [f.key]: message });
      }
      out[f.key] = r.value ?? blank;
    } else out[f.key] = values[f.key] ?? blank;
  }
  return out;
}
