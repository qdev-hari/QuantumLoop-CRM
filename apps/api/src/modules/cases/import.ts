// Cases from a spreadsheet. Every row goes through the same code as the Add case form, so a row can never
// do more than the person could do by hand. Checking runs it all and undoes it; importing keeps the good
// rows and gives the rest back with what is wrong, ready to be corrected and sent again.
import { caseNumber, closedStages, type FieldDef, hasOptions, type RecordConfig } from "@crm/shared/records";
import { and, asc, eq, isNull, notInArray, sql } from "drizzle-orm";
import { db } from "../../db/client";
import { borrowers, branches, cases, lenders, users } from "../../db/schema";
import { logActivity } from "../../lib/audit";
import type { CurrentUser } from "../../lib/context";
import { AppError, badRequest } from "../../lib/errors";
import { sameText } from "../../lib/sqlx";
import { transaction } from "../../lib/tx";
import { caseConfig } from "../customize/service";
import { notify } from "../notifications/service";
import { readDate } from "../renewals/import";
import { assignable, visibleCases } from "./policy";
import { type CaseInput, changed, createCase } from "./service";

export const MAX_ROWS = 1000;

/** Columns that are not fields of the setup. */
const FIXED = {
  lender: "Lender",
  borrower: "Borrower name",
  branch: "Branch",
  assignee: "Assign to",
  manager: "Managed by",
  told: "Borrower told on",
} as const;

const shownFields = (config: RecordConfig) => config.fields.filter((f) => !f.hidden && f.type !== "file");

/** Undoes a row that was only being checked. */
class Undo extends Error {}

const norm = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, " ");

export async function importCases(me: CurrentUser, sheet: Array<Record<string, string>>, commit: boolean) {
  const rows = sheet.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [norm(k), v.trim()])));
  if (!rows.length) throw badRequest("That file has no rows under its heading.");
  if (rows.length > MAX_ROWS)
    throw badRequest(`That file has ${rows.length} rows. Send up to ${MAX_ROWS} at a time.`);
  const headers = new Set(Object.keys(rows[0]!));
  const lacking = [FIXED.lender, FIXED.borrower].filter((h) => !headers.has(norm(h)));
  if (lacking.length)
    throw badRequest(
      `The file has no column called ${lacking.join(" or ")}. Download the template to see the columns.`,
    );

  const config = await caseConfig();
  const fields = shownFields(config);
  const [lenderRows, branchRows, people, codes, everyone] = await Promise.all([
    db.select().from(lenders).where(isNull(lenders.closedAt)),
    db.select().from(branches).where(isNull(branches.closedAt)),
    assignable(me),
    db.select({ id: users.id, email: users.email, code: users.employeeCode }).from(users),
    db.select({ id: users.id, name: users.name }).from(users).where(isNull(users.deactivatedAt)),
  ]);
  const known = new Set([...Object.values(FIXED).map(norm), ...fields.map((f) => norm(f.label))]);
  const ignored = [...headers].filter((h) => h && !known.has(h));

  const pick = <T extends { name: string }>(list: T[], text: string, what: string): T => {
    const found = list.filter((x) => norm(x.name) === norm(text));
    if (found.length !== 1) throw badRequest(`${what} "${text}" is not on your list.`);
    return found[0]!;
  };
  const date = (text: string, label: string) => {
    const d = readDate(text);
    if (!d) throw badRequest(`${label}: write the date as 31/12/2026.`);
    return d;
  };
  /** Someone by name, email or employee ID, among the people this person may give cases to. */
  const assigneeOf = (text: string, label: string = FIXED.assignee, among = people) => {
    const t = norm(text);
    const found = among.filter((p) => {
      const c = codes.find((x) => x.id === p.id);
      return [p.name, c?.email, c?.code].some((x) => x && norm(x) === t);
    });
    if (found.length !== 1)
      throw badRequest(
        `${label} "${text}": ${found.length ? "more than one person matches" : "nobody you look after matches"}. Use their employee ID.`,
      );
    return found[0]!.id;
  };
  const readCell = (f: FieldDef, text: string): unknown => {
    if (!text) return undefined;
    if (f.type === "date") return date(text, f.label);
    if (f.type === "person") return pick(everyone, text, f.label).id;
    if (f.type === "multi_choice")
      return text
        .split(/[,;]/)
        .map((x) => x.trim())
        .filter(Boolean);
    return text;
  };

  async function readRow(
    row: Record<string, string>,
  ): Promise<CaseInput & { borrowerId?: number; assigneeId?: number | null; managerId?: number }> {
    const cell = (label: string) => row[norm(label)] ?? "";
    const lender = cell(FIXED.lender);
    const name = cell(FIXED.borrower);
    if (!lender) throw badRequest("Lender is empty.");
    if (!name) throw badRequest("Borrower name is empty.");
    const input: Record<string, unknown> = {};
    const custom: Record<string, unknown> = {};
    for (const f of fields) {
      const value = readCell(f, cell(f.label));
      if (value === undefined) continue;
      if (f.builtIn) input[f.key] = value;
      else custom[f.key] = value;
    }
    // The same person in an earlier case this person can see: one borrower, several cases.
    const phone = String(input.phone ?? "").replace(/\D/g, "");
    const [same] = phone
      ? await db
          .select({ id: borrowers.id })
          .from(borrowers)
          .innerJoin(cases, eq(cases.borrowerId, borrowers.id))
          .where(
            and(
              sameText(borrowers.name, name),
              sql`right(regexp_replace(coalesce(${borrowers.phone}, ''), '\\D', '', 'g'), 10) = ${phone.slice(-10)}`,
              visibleCases(me),
            ),
          )
          .limit(1)
      : [];
    const told = cell(FIXED.told);
    const branch = cell(FIXED.branch);
    const assignee = cell(FIXED.assignee);
    const manager = cell(FIXED.manager);
    return {
      ...input,
      custom,
      lenderId: pick(lenderRows, lender, "Lender").id,
      borrowerName: name,
      borrowerId: same?.id,
      ...(branch ? { branchId: pick(branchRows, branch, "Branch").id } : {}),
      noticeOn: told ? date(told, FIXED.told) : null,
      assigneeId: assignee ? assigneeOf(assignee) : null,
      // Among those whose role may manage cases. Empty: the assignee's supervisor, or the importer.
      ...(manager
        ? {
            managerId: assigneeOf(
              manager,
              FIXED.manager,
              people.filter((p) => p.manages),
            ),
          }
        : {}),
    };
  }

  const seen = new Map<string, number>();
  const seenPerson = new Map<string, number>();
  const closed = closedStages(config);
  const failed: Array<{ line: number; problem: string; values: string[] }> = [];
  const given = new Map<number, number>();
  let good = 0;
  let first: number | null = null;
  for (const [i, row] of rows.entries()) {
    const line = i + 2; // row 1 is the heading
    try {
      const input = await readRow(row);
      const reference = String(input.reference ?? "")
        .trim()
        .toLowerCase();
      const key = `${input.lenderId}:${reference}`;
      if (reference && seen.has(key))
        throw badRequest(`The same lender and reference are on row ${seen.get(key)}.`);
      // Without the bank's reference, the same borrower and lender is the same loan.
      const phone = String(input.phone ?? "")
        .replace(/\D/g, "")
        .slice(-10);
      const person = `${input.lenderId}:${norm(input.borrowerName ?? "")}:${phone}`;
      if (!reference && phone && seenPerson.has(person))
        throw badRequest(`The same lender and borrower are on row ${seenPerson.get(person)}.`);
      if (!reference && input.borrowerId) {
        const [open] = await db
          .select({ id: cases.id })
          .from(cases)
          .where(
            and(
              eq(cases.borrowerId, input.borrowerId),
              eq(cases.lenderId, input.lenderId!),
              closed.length ? notInArray(cases.stage, closed) : undefined,
            ),
          )
          .limit(1);
        if (open)
          throw badRequest(
            `This borrower already has an open case with this lender: ${caseNumber(open.id)}. If it is another loan, add its bank reference.`,
          );
      }
      if (commit) {
        const { id } = await createCase(me, input, { quiet: true });
        first ??= id;
      } else
        await transaction(async () => {
          await createCase(me, input, { quiet: true, trial: true });
          throw new Undo();
        }).catch((err) => {
          if (!(err instanceof Undo)) throw err;
        });
      if (reference) seen.set(key, line);
      else if (phone) seenPerson.set(person, line);
      if (input.assigneeId) given.set(input.assigneeId, (given.get(input.assigneeId) ?? 0) + 1);
      good += 1;
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      failed.push({
        line,
        problem: err.message,
        values: Object.keys(sheet[0]!).map((h) => sheet[i]![h] ?? ""),
      });
    }
  }

  if (commit && good)
    await transaction(async (tx) => {
      // One notice each, not one per case.
      for (const [userId, n] of given)
        if (userId !== me.id)
          await notify(tx, {
            userId,
            kind: "case_assigned",
            actorId: me.id,
            title: n === 1 ? "A case was assigned to you" : `${n} cases were assigned to you`,
          });
      await logActivity(
        tx,
        me,
        "Cases Imported",
        "case",
        null,
        `${good} cases`,
        `From ${caseNumber(first!)}. ${failed.length} rows refused.`,
      );
      changed();
    });
  return { total: rows.length, good, failed, headers: Object.keys(sheet[0]!), ignored, saved: commit };
}

/** The workbook to fill in: this company's own fields and choices. */
export async function caseTemplate(me: CurrentUser) {
  const ExcelJS = (await import("exceljs")).default;
  const config = await caseConfig();
  const fields = shownFields(config);
  const [lenderRows, branchRows, people] = await Promise.all([
    db.select().from(lenders).where(isNull(lenders.closedAt)).orderBy(asc(lenders.name)),
    db.select().from(branches).where(isNull(branches.closedAt)).orderBy(asc(branches.name)),
    assignable(me),
  ]);
  const choices = (f: FieldDef) => f.options.filter((o) => !o.off).map((o) => o.label);
  const example = (f: FieldDef) =>
    hasOptions(f.type)
      ? (choices(f)[0] ?? "")
      : ((
          { number: "10", money: "125000", date: "31/12/2026", yes_no: "Yes", phone: "9848000000" } as Record<
            string,
            string
          >
        )[f.type] ?? "");
  const columns: Array<[name: string, example: string, note: string]> = [
    [
      FIXED.lender,
      lenderRows[0]?.name ?? "",
      `Required. One of: ${lenderRows.map((l) => l.name).join(", ") || "add lenders under Customise first"}`,
    ],
    [FIXED.borrower, "Sample Borrower", "Required."],
    ...fields.map(
      (f) =>
        [
          f.label,
          example(f),
          [
            f.required && "Required.",
            hasOptions(f.type) && `One of: ${choices(f).join(", ")}`,
            f.type === "date" && "As 31/12/2026.",
            f.key === "reference" && "A reference the lender already has is refused.",
          ]
            .filter(Boolean)
            .join(" "),
        ] as [string, string, string],
    ),
    [
      FIXED.branch,
      branchRows[0]?.name ?? "",
      `Empty: your own branch. One of: ${branchRows.map((b) => b.name).join(", ") || "none yet"}`,
    ],
    [
      FIXED.assignee,
      "",
      `Name, email or employee ID. You can choose: ${people
        .map((p) => p.name)
        .slice(0, 30)
        .join(", ")}`,
    ],
    [
      FIXED.manager,
      "",
      `Empty: the person the assignee reports to, or you. Name, email or employee ID of: ${people
        .filter((p) => p.manages)
        .map((p) => p.name)
        .slice(0, 30)
        .join(", ")}`,
    ],
    [FIXED.told, "", "When the notice reached the borrower, as 31/12/2026."],
  ];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Cases", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.addRow(columns.map(([n]) => n)).font = { bold: true };
  ws.addRow(columns.map(([, e]) => e)).font = { italic: true, color: { argb: "FF888888" } };
  columns.forEach(([n], i) => {
    // Text, so Excel keeps long account numbers and leading zeros as typed.
    ws.getColumn(i + 1).width = Math.max(16, n.length + 4);
    ws.getColumn(i + 1).numFmt = "@";
  });
  const help = wb.addWorksheet("How to fill it in");
  help.getColumn(1).width = 26;
  help.getColumn(2).width = 100;
  help.addRow(["Delete the grey example row before sending the file."]);
  help.addRow([]);
  for (const [n, , note] of columns) help.addRow([n, note || "Optional."]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
