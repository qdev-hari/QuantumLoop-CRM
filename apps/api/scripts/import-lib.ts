// Import the Flask SQLite database and its files into v2 (PLAN 5.3). Repeatable: refuses a
// non-empty target unless --reset is given. Opens SQLite read-only and never writes to it.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, parse, resolve } from "node:path";
import { ROLES, STAGES } from "@crm/shared/enums";
import { isIsoDate, istToDate } from "@crm/shared/time";
import postgres from "postgres";

type Kind = "int" | "text" | "ts" | "date" | "bool" | "num" | "textArr" | "intArr" | "time";
type Col = { kind: Kind; fk?: string; required?: boolean; from?: string };
type Spec = {
  table: string;
  cols: Record<string, Kind | Col>;
  key?: string[]; // composite key when there is no id
  fixRow?: (row: Record<string, unknown>, report: Report) => Record<string, unknown> | null;
  deferred?: string[]; // self-references filled in after all rows exist
};

const LEGACY_STAGES: Record<string, string> = { "Not Interested": "Lost", Converted: "Won" };

const SPECS: Spec[] = [
  {
    table: "users",
    cols: {
      id: "int",
      username: "text",
      name: "text",
      role: "text",
      email: "text",
      google_sub: "text",
      last_login_at: "ts",
      created_at: "ts",
    },
    fixRow: (r, rep) => {
      if (!(ROLES as readonly string[]).includes(String(r.role))) {
        rep.note(`users ${r.id}: unknown role "${r.role}" set to telecaller`);
        r.role = "telecaller";
      }
      if (r.email === "") r.email = null;
      if (r.google_sub === "") r.google_sub = null;
      return r;
    },
  },
  {
    table: "companies",
    cols: {
      id: "int",
      name: "text",
      industry: "text",
      phone: "text",
      alternate_phone: "text",
      email: "text",
      website: "text",
      notes: "text",
      billing_address: "text",
      gstin: "text",
      pan: "text",
      cin: "text",
      address: "text",
      city: "text",
      state: "text",
      pincode: "text",
      country: "text",
      status: "text",
      account_owner_id: { kind: "int", fk: "users" },
      gbp_link: "text",
      created_at: "ts",
      updated_at: "ts",
    },
  },
  {
    table: "contacts",
    cols: {
      id: "int",
      company_id: { kind: "int", fk: "companies", required: true },
      name: "text",
      designation: "text",
      phone: "text",
      alternate_phone: "text",
      email: "text",
      linkedin: "text",
      notes: "text",
      is_primary: "bool",
      created_at: "ts",
      updated_at: "ts",
    },
  },
  {
    table: "leads",
    cols: {
      id: "int",
      name: "text",
      phone: "text",
      email: "text",
      source: "text",
      stage: "text",
      tags: "text",
      follow_up_date: "date",
      owner_id: { kind: "int", fk: "users" },
      company_id: { kind: "int", fk: "companies" },
      contact_id: { kind: "int", fk: "contacts" },
      industry: "text",
      designation: "text",
      alternate_phone: "text",
      website_status: "text",
      website_url: "text",
      website_quality: "text",
      google_presence: "text",
      social_presence: "text",
      services_required: "textArr",
      other_service_description: "text",
      decision_maker: "text",
      interest_level: "text",
      priority: "text",
      budget_range: "text",
      estimated_project_value: "text",
      expected_timeline: "text",
      lost_reason: "text",
      qualification_notes: "text",
      requirement_notes: "text",
      internal_notes: "text",
      followup_manager_id: { kind: "int", fk: "users" },
      followup_requested_by: { kind: "int", fk: "users" },
      followup_note: "text",
      followup_requested_at: "ts",
      created_at: "ts",
      updated_at: "ts",
    },
    fixRow: (r, rep) => {
      const legacy = LEGACY_STAGES[String(r.stage)];
      if (legacy) {
        r.stage = legacy;
        if (legacy === "Lost" && !r.lost_reason) r.lost_reason = "Other";
      }
      if (!(STAGES as readonly string[]).includes(String(r.stage))) {
        rep.note(`leads ${r.id}: unknown stage "${r.stage}" set to New`);
        r.stage = "New";
      }
      if (r.phone === null) r.phone = "";
      return r;
    },
  },
  {
    table: "call_logs",
    cols: {
      id: "int",
      lead_id: { kind: "int", fk: "leads", required: true },
      user_id: { kind: "int", fk: "users" },
      outcome: "text",
      note: "text",
      created_at: "ts",
    },
  },
  {
    table: "lead_activities",
    cols: {
      id: "int",
      lead_id: { kind: "int", fk: "leads", required: true },
      event: "text",
      detail: "text",
      user_id: { kind: "int", fk: "users" },
      user_name: "text",
      created_at: "ts",
    },
  },
  {
    table: "lead_shares",
    cols: {
      id: "int",
      lead_id: { kind: "int", fk: "leads", required: true },
      user_id: { kind: "int", fk: "users", required: true },
      granted_by: { kind: "int", fk: "users" },
      created_at: "ts",
    },
  },
  {
    table: "activity_logs",
    cols: {
      id: "int",
      user_id: { kind: "int", fk: "users" },
      user_name: "text",
      action: "text",
      entity_type: "text",
      entity_id: "int",
      entity_label: "text",
      details: "text",
      created_at: "ts",
    },
  },
  {
    table: "admin_login_attempts",
    cols: { id: "int", username: "text", remote_addr: "text", success: "bool", attempted_at: "ts" },
  },
  {
    table: "field_work_sessions",
    cols: {
      id: "int",
      user_id: { kind: "int", fk: "users" },
      work_date: "date",
      started_at: "ts",
      ended_at: "ts",
      end_source: "text",
      status: "text",
      created_at: "ts",
    },
  },
  {
    table: "field_visits",
    cols: {
      id: "int",
      lead_id: { kind: "int", fk: "leads" },
      company_id: { kind: "int", fk: "companies" },
      assigned_to: { kind: "int", fk: "users" },
      created_by: { kind: "int", fk: "users" },
      origin: "text",
      scheduled_date: "date",
      scheduled_time: "time",
      location_address: "text",
      purpose: "text",
      contact_person: "text",
      contact_designation: "text",
      contact_phone: "text",
      contact_email: "text",
      status: "text",
      session_id: { kind: "int", fk: "field_work_sessions" },
      checkin_at: "ts",
      checkin_lat: "num",
      checkin_lng: "num",
      checkin_accuracy: "num",
      location_status: "text",
      completed_at: "ts",
      people_met: "text",
      discussion: "text",
      outcome: "text",
      notes: "text",
      next_action: "text",
      follow_up_date: "date",
      no_card_reason: "text",
      no_card_explanation: "text",
      submitted_at: "ts",
      review_status: "text",
      reviewed_by: { kind: "int", fk: "users" },
      reviewed_at: "ts",
      review_comment: "text",
      created_at: "ts",
      updated_at: "ts",
    },
  },
  {
    table: "field_visit_photos",
    cols: {
      id: "int",
      visit_id: { kind: "int", fk: "field_visits", required: true },
      photo_type: "text",
      stored_name: "text",
      mime_type: "text",
      byte_size: "int",
      sha256: "text",
      captured_at: "ts",
      created_at: "ts",
    },
  },
  {
    table: "company_settings",
    cols: {
      id: "int",
      name: "text",
      address_lines: "text",
      website: "text",
      gstin: "text",
      pan: "text",
      bank_name: "text",
      ifsc: "text",
      account_no: "text",
      bank_branch: "text",
      upi_id: "text",
      default_terms: "text",
      default_notes: "text",
      invoice_prefix: "text",
    },
  },
  {
    table: "invoices",
    cols: {
      id: "int",
      invoice_no: "text",
      invoice_date: "text",
      company_id: { kind: "int", fk: "companies" },
      bill_name: "text",
      bill_address: "text",
      bill_gstin: "text",
      bill_pan: "text",
      bill_website: "text",
      bill_contact_name: "text",
      bill_contact_email: "text",
      bill_contact_phone: "text",
      ship_name: "text",
      ship_address: "text",
      ship_gstin: "text",
      ship_pan: "text",
      ship_website: "text",
      ship_state: "text",
      notes: "text",
      terms: "text",
      tax_mode: "text",
      cgst_pct: "num",
      sgst_pct: "num",
      igst_pct: "num",
      received_amount: "num",
      total_amount: "num",
      created_by: { kind: "int", fk: "users" },
      created_at: "ts",
    },
    fixRow: (r) => {
      r.tax_mode ??= "INTRA";
      r.cgst_pct ??= 0;
      r.sgst_pct ??= 0;
      r.igst_pct ??= 0;
      r.received_amount ??= 0;
      r.total_amount ??= 0;
      return r;
    },
  },
  {
    table: "invoice_items",
    cols: {
      id: "int",
      invoice_id: { kind: "int", fk: "invoices", required: true },
      item_name: "text",
      code: "text",
      qty: "num",
      rate: "num",
      tax_pct: "num",
    },
  },
  {
    table: "projects",
    cols: {
      id: "int",
      name: "text",
      lead_id: { kind: "int", fk: "leads" },
      company_id: { kind: "int", fk: "companies" },
      project_manager_id: { kind: "int", fk: "users", required: true },
      project_type: "text",
      status: "text",
      priority: "text",
      start_date: "date",
      target_date: "date",
      budget: "num",
      description: "text",
      created_by: { kind: "int", fk: "users" },
      created_at: "ts",
      updated_at: "ts",
    },
  },
  {
    table: "project_members",
    key: ["project_id", "user_id"],
    cols: {
      project_id: { kind: "int", fk: "projects", required: true },
      user_id: { kind: "int", fk: "users", required: true },
      added_at: "ts",
    },
  },
  {
    table: "project_tasks",
    cols: {
      id: "int",
      project_id: "int",
      title: "text",
      description: "text",
      assignee_id: "int",
      start_date: "date",
      due_date: "date",
      priority: "text",
      status: "text",
      estimated_hours: "num",
      created_by: "int",
      created_at: "ts",
      updated_at: "ts",
      completed_at: "ts",
    },
  },
  {
    table: "project_personal_notes",
    key: ["project_id", "user_id"],
    cols: {
      project_id: { kind: "int", fk: "projects", required: true },
      user_id: { kind: "int", fk: "users", required: true },
      body: "text",
      revision: "int",
      updated_at: "ts",
    },
  },
  {
    table: "project_activities",
    cols: {
      id: "int",
      project_id: { kind: "int", fk: "projects", required: true },
      user_id: { kind: "int", fk: "users" },
      event: "text",
      detail: "text",
      created_at: "ts",
    },
  },
  {
    table: "work_tasks",
    deferred: ["parent_id", "next_task_id"],
    cols: {
      id: "int",
      parent_id: { kind: "int", fk: "work_tasks" },
      project_id: { kind: "int", fk: "projects" },
      title: "text",
      description: "text",
      status: "text",
      priority: "text",
      start_date: "date",
      due_date: "date",
      start_time: "time",
      due_time: "time",
      estimate_minutes: "int",
      repeat: "text",
      next_task_id: { kind: "int", fk: "work_tasks" },
      legacy_project_task_id: "int",
      created_by: { kind: "int", fk: "users" },
      created_at: "ts",
      updated_at: "ts",
      completed_at: "ts",
    },
    fixRow: (r) => {
      if (r.priority === "") r.priority = null;
      if (r.repeat === "") r.repeat = null;
      return r;
    },
  },
  {
    table: "work_task_assignees",
    key: ["task_id", "user_id"],
    cols: {
      task_id: { kind: "int", fk: "work_tasks", required: true },
      user_id: { kind: "int", fk: "users", required: true },
    },
  },
  {
    table: "work_task_tags",
    key: ["task_id", "tag"],
    cols: { task_id: { kind: "int", fk: "work_tasks", required: true }, tag: "text" },
  },
  {
    table: "work_task_events",
    cols: {
      id: "int",
      task_id: { kind: "int", fk: "work_tasks", required: true },
      user_id: { kind: "int", fk: "users" },
      kind: "text",
      body: "text",
      created_at: "ts",
    },
  },
  {
    table: "work_task_files",
    cols: {
      id: "int",
      task_id: { kind: "int", fk: "work_tasks", required: true },
      user_id: { kind: "int", fk: "users" },
      original_name: "text",
      stored_name: "text",
      size: "int",
      created_at: "ts",
    },
  },
  {
    table: "work_task_links",
    cols: {
      id: "int",
      task_id: { kind: "int", fk: "work_tasks", required: true },
      url: "text",
      label: "text",
      user_id: { kind: "int", fk: "users" },
      created_at: "ts",
      removed_at: "ts",
    },
  },
  {
    table: "work_task_time",
    cols: {
      id: "int",
      task_id: { kind: "int", fk: "work_tasks", required: true },
      user_id: { kind: "int", fk: "users" },
      started_at: "ts",
      ended_at: "ts",
      seconds: "int",
    },
  },
  {
    table: "personal_reminders",
    cols: {
      id: "int",
      user_id: { kind: "int", fk: "users", required: true },
      title: "text",
      notes: "text",
      remind_at: "ts",
      completed: "bool",
      repeat_unit: "text",
      repeat_every: "int",
      repeat_days: "intArr",
      repeat_until: "date",
      snoozed_until: "ts",
    },
    fixRow: (r) => {
      r.repeat_unit ??= "";
      r.repeat_every ??= 1;
      return r;
    },
  },
  {
    table: "chat_messages",
    cols: {
      id: "int",
      sender_id: { kind: "int", fk: "users", required: true },
      recipient_id: { kind: "int", fk: "users", required: true },
      body: "text",
      sent_at: "ts",
      is_read: "bool",
      client_id: "text",
    },
  },
  {
    table: "notifications",
    cols: {
      id: "int",
      user_id: { kind: "int", fk: "users", required: true },
      kind: "text",
      task_id: { kind: "int", fk: "work_tasks" },
      lead_id: { kind: "int", fk: "leads" },
      actor_id: { kind: "int", fk: "users" },
      title: "text",
      body: "text",
      due_on: "date",
      created_at: "ts",
      read_at: "ts",
    },
  },
];

class Report {
  counts: Array<{ table: string; source: number; target: number; skipped: number; nulled: number }> = [];
  notes: string[] = [];
  private clears = new Map<string, number>();
  note(msg: string) {
    this.notes.push(msg);
  }
  /** A reference to a row that no longer exists, cleared; grouped so one deleted user is one line. */
  cleared(key: string) {
    this.clears.set(key, (this.clears.get(key) ?? 0) + 1);
  }
  clearedLines() {
    return [...this.clears].map(([k, n]) => `${k} does not exist: cleared on ${n} row(s)`);
  }
}

/** IST wall-clock text ("YYYY-MM-DD HH:MM:SS", "YYYY-MM-DDTHH:MM", "YYYY-MM-DD") → instant. */
function parseIstStamp(value: unknown): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const m = String(value)
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?/);
  if (!m || !isIsoDate(m[1])) return null;
  return istToDate(m[1]!, m[2] ?? "00:00:00");
}

function convert(kind: Kind, value: unknown, label: string, report: Report): unknown {
  if (value === undefined) return null;
  switch (kind) {
    case "int": {
      if (value === null || value === "") return null;
      const n = Number(value);
      return Number.isFinite(n) ? Math.trunc(n) : null;
    }
    case "num": {
      if (value === null || value === "") return null;
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
    case "bool":
      return value === null ? false : Boolean(Number(value));
    case "ts": {
      const d = parseIstStamp(value);
      if (value && !d) report.note(`${label}: unreadable timestamp "${value}" left empty`);
      return d;
    }
    case "date": {
      if (value === null || value === "") return null;
      const s = String(value).slice(0, 10);
      if (isIsoDate(s)) return s;
      report.note(`${label}: unreadable date "${value}" left empty`);
      return null;
    }
    case "time": {
      if (value === null || value === "") return null;
      const s = String(value).slice(0, 5);
      if (/^[0-2]\d:[0-5]\d$/.test(s)) return s;
      report.note(`${label}: unreadable time "${value}" left empty`);
      return null;
    }
    case "textArr":
      return String(value ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    case "intArr":
      return String(value ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => /^\d+$/.test(s))
        .map(Number);
    default:
      return value;
  }
}

function parseArgs(args: string[]) {
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const [dbPath, instanceDir] = args.filter((a) => !a.startsWith("--"));
  if (!dbPath || !instanceDir) {
    console.error("Usage: import <path-to-leads.db> <path-to-instance-dir> [--reset]");
    process.exit(2);
  }
  return { dbPath: resolve(dbPath), instanceDir: resolve(instanceDir), reset: flags.has("--reset") };
}

function dataDir() {
  return resolve(process.env.DATA_DIR ?? "./data");
}

async function targetIsEmpty(sql: postgres.Sql) {
  const [row] = await sql<{ n: number }[]>`
    SELECT (SELECT count(*) FROM users) + (SELECT count(*) FROM leads) + (SELECT count(*) FROM companies) AS n`;
  return Number(row!.n) === 0;
}

export async function importSqlite(args: string[]) {
  const { dbPath, instanceDir, reset } = parseArgs(args);
  if (!existsSync(dbPath)) throw new Error(`No SQLite file at ${dbPath}`);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const src = new Database(dbPath, { readonly: true });
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  const report = new Report();

  try {
    if (!(await targetIsEmpty(sql))) {
      if (!reset) throw new Error("The target database already has data. Re-run with --reset to replace it.");
      const tables = SPECS.map((s) => `"${s.table}"`).join(", ");
      await sql.unsafe(`TRUNCATE ${tables}, "sessions" RESTART IDENTITY CASCADE`);
    }

    await sql.begin(async (tx) => {
      const ids = new Map<string, Set<number>>();
      for (const spec of SPECS) {
        const srcCols = new Set(
          (src.query(`PRAGMA table_info("${spec.table}")`).all() as Array<{ name: string }>).map(
            (c) => c.name,
          ),
        );
        if (!srcCols.size) {
          report.counts.push({ table: spec.table, source: 0, target: 0, skipped: 0, nulled: 0 });
          continue;
        }
        const rows = src.query(`SELECT * FROM "${spec.table}" ORDER BY rowid`).all() as Array<
          Record<string, unknown>
        >;
        let skipped = 0;
        let nulled = 0;
        const out: Array<Record<string, unknown>> = [];
        const deferred: Array<{ id: number; values: Record<string, unknown> }> = [];
        const own = new Set<number>(rows.map((r) => Number(r.id)).filter(Number.isFinite));
        if (spec.cols.id) ids.set(spec.table, own);

        rowLoop: for (const raw of rows) {
          let row: Record<string, unknown> = {};
          for (const [col, def] of Object.entries(spec.cols)) {
            const c: Col = typeof def === "string" ? { kind: def } : def;
            const label = `${spec.table} ${raw.id ?? ""}.${col}`;
            let value = convert(
              c.kind,
              srcCols.has(c.from ?? col) ? raw[c.from ?? col] : null,
              label,
              report,
            );
            if (c.fk && value !== null) {
              const targetIds = ids.get(c.fk);
              if (!targetIds?.has(value as number)) {
                if (c.required) {
                  report.note(
                    `${spec.table} ${raw.id ?? JSON.stringify(raw)}: skipped, ${col}=${value} has no ${c.fk} row`,
                  );
                  skipped += 1;
                  continue rowLoop;
                }
                report.cleared(`${spec.table}.${col} → ${c.fk} ${value}`);
                nulled += 1;
                value = null;
              }
            }
            row[col] = value;
          }
          if (spec.fixRow) {
            const fixed = spec.fixRow(row, report);
            if (!fixed) {
              skipped += 1;
              continue;
            }
            row = fixed;
          }
          if (spec.deferred) {
            const later: Record<string, unknown> = {};
            for (const col of spec.deferred) {
              later[col] = row[col];
              row[col] = null;
            }
            if (Object.values(later).some((v) => v !== null))
              deferred.push({ id: row.id as number, values: later });
          }
          out.push(row);
        }

        const columns = Object.keys(spec.cols);
        for (let i = 0; i < out.length; i += 500) {
          const batch = out.slice(i, i + 500);
          // Identity columns are GENERATED BY DEFAULT, so explicit ids are accepted as they are.
          await tx`INSERT INTO ${tx(spec.table)} ${tx(batch as never, ...columns)}`;
        }
        for (const d of deferred) {
          await tx`UPDATE ${tx(spec.table)} SET ${tx(d.values as never)} WHERE id = ${d.id}`;
        }
        if (spec.cols.id && !spec.key) {
          await tx.unsafe(
            `SELECT setval(pg_get_serial_sequence('"${spec.table}"', 'id'), coalesce(max(id), 1), max(id) IS NOT NULL) FROM "${spec.table}"`,
          );
        }
        report.counts.push({ table: spec.table, source: rows.length, target: out.length, skipped, nulled });
      }
      // The old system had fixed statuses; what they mean is kept beside them now.
      await tx`UPDATE work_tasks SET closed_as = 'won', completed_at = coalesce(completed_at, updated_at) WHERE status = 'Complete'`;
      await tx`UPDATE projects SET closed_as = CASE status WHEN 'Completed' THEN 'won' ELSE 'stopped' END WHERE status IN ('Completed', 'Cancelled')`;
    });

    copyFiles(instanceDir, report);
    await checkPhotos(sql, report);
  } finally {
    src.close();
    await sql.end();
  }

  printReport(report);
}

function copyFiles(instanceDir: string, report: Report) {
  const out = dataDir();
  for (const sub of ["field_visit_photos", "task_files"]) {
    const from = join(instanceDir, sub);
    const to = join(out, sub);
    mkdirSync(to, { recursive: true });
    if (!existsSync(from)) {
      report.note(`files: ${from} does not exist, nothing copied`);
      continue;
    }
    copyTree(from, to);
    report.note(`files: copied ${countFiles(from)} file(s) from ${sub}`);
  }
}

function copyTree(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    const src = join(from, entry);
    const dst = join(to, entry);
    if (statSync(src).isDirectory()) copyTree(src, dst);
    else copyFileSync(src, dst);
  }
}

function countFiles(dir: string): number {
  let n = 0;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    n += statSync(p).isDirectory() ? countFiles(p) : 1;
  }
  return n;
}

/** Resolve each photo file (same stem with .jpg/.jpeg/.webp, as Flask's _resolve_photo_file) and check its checksum. */
async function checkPhotos(sql: postgres.Sql, report: Report) {
  const dir = join(dataDir(), "field_visit_photos");
  const photos = await sql<
    { id: number; stored_name: string; sha256: string; byte_size: number }[]
  >`SELECT id, stored_name, sha256, byte_size FROM field_visit_photos ORDER BY id`;
  let missing = 0;
  let mismatched = 0;
  for (const p of photos) {
    let name = p.stored_name;
    if (!existsSync(join(dir, name))) {
      const stem = parse(name).name;
      const alt = [".webp", ".jpg", ".jpeg"].map((e) => stem + e).find((n) => existsSync(join(dir, n)));
      if (!alt) {
        missing += 1;
        report.note(`photo ${p.id}: file ${p.stored_name} is missing`);
        continue;
      }
      const bytes = readFileSync(join(dir, alt));
      const mime = alt.endsWith(".webp") ? "image/webp" : "image/jpeg";
      await sql`UPDATE field_visit_photos SET stored_name = ${alt}, mime_type = ${mime}, byte_size = ${bytes.length},
        sha256 = ${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")} WHERE id = ${p.id}`;
      report.note(`photo ${p.id}: using ${alt} in place of ${p.stored_name}`);
      name = alt;
      continue;
    }
    const bytes = readFileSync(join(dir, name));
    const sha = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    if (sha !== p.sha256 || bytes.length !== p.byte_size) {
      mismatched += 1;
      report.note(`photo ${p.id}: checksum or size differs from the database record`);
    }
  }
  report.note(
    `photos: ${photos.length} checked, ${missing} missing, ${mismatched} with a different checksum`,
  );
}

function printReport(report: Report) {
  console.log("\nTable                        source  target  skipped  cleared");
  for (const c of report.counts) {
    console.log(
      `${c.table.padEnd(28)} ${String(c.source).padStart(6)}  ${String(c.target).padStart(6)}  ${String(c.skipped).padStart(7)}  ${String(c.nulled).padStart(7)}`,
    );
  }
  const lines = [...report.clearedLines(), ...report.notes];
  if (lines.length) {
    console.log("\nNotes:");
    for (const n of lines) console.log(`  - ${n}`);
  }
  const bad = report.counts.filter((c) => c.source !== c.target);
  console.log(
    bad.length ? `\n${bad.length} table(s) have skipped rows — see notes.` : "\nAll rows imported.",
  );
}

/** Compare row counts and files on their own, without importing. */
export async function verifyImport(args: string[]) {
  const { dbPath } = parseArgs(args);
  const src = new Database(dbPath, { readonly: true });
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  let ok = true;
  try {
    console.log("Table                        source  target");
    for (const spec of SPECS) {
      const exists = src.query(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(spec.table);
      // Rows whose required parent no longer exists are skipped by the import (Postgres would
      // cascade-delete them), so they are not expected in the target.
      const required = Object.entries(spec.cols)
        .map(([col, def]) => [col, typeof def === "string" ? { kind: def } : def] as const)
        .filter(([, c]) => c.required && c.fk);
      const where = required.length
        ? `WHERE ${required.map(([col, c]) => `"${col}" IN (SELECT id FROM "${c.fk}")`).join(" AND ")}`
        : "";
      const source = exists
        ? Number((src.query(`SELECT count(*) AS n FROM "${spec.table}" ${where}`).get() as { n: number }).n)
        : 0;
      const [row] = await sql.unsafe(`SELECT count(*)::int AS n FROM "${spec.table}"`);
      const target = Number(row!.n);
      if (source !== target) ok = false;
      console.log(
        `${spec.table.padEnd(28)} ${String(source).padStart(6)}  ${String(target).padStart(6)}${source !== target ? "  <- differs" : ""}`,
      );
    }
    const report = new Report();
    await checkPhotos(sql, report);
    const tf = await sql<{ stored_name: string }[]>`SELECT stored_name FROM work_task_files`;
    const missingTaskFiles = tf.filter((f) => !existsSync(join(dataDir(), "task_files", f.stored_name)));
    for (const n of report.notes) console.log(`  - ${n}`);
    console.log(`  - task files: ${tf.length} recorded, ${missingTaskFiles.length} missing on disk`);
    if (
      missingTaskFiles.length ||
      report.notes.some((n) => /missing|differs/.test(n) && !/0 missing, 0/.test(n))
    )
      ok = false;
  } finally {
    src.close();
    await sql.end();
  }
  console.log(ok ? "\nVerification passed." : "\nVerification found differences.");
  return ok;
}
