// A report as an Excel workbook or a CSV file.
import type { ReportColumn, ReportRow } from "@crm/shared/reports";
import { currentTenant } from "../../tenancy/context";

/**
 * A spreadsheet runs text that starts like a formula, and some of this text was typed by people. Put an
 * apostrophe before it. Numbers stay numbers: they never come through here as text.
 */
const plain = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

export function csvFile(columns: ReportColumn[], rows: ReportRow[]) {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return "";
    const text = typeof v === "number" ? String(v) : plain(v);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [columns.map((c) => cell(c.label)), ...rows.map((r) => columns.map((c) => cell(r[c.key])))];
  // The mark at the start makes Excel read ₹ and Telugu names correctly.
  return new TextEncoder().encode(`﻿${lines.map((l) => l.join(",")).join("\r\n")}\r\n`);
}

export async function excelFile(
  title: string,
  about: Array<[string, string]>,
  columns: ReportColumn[],
  rows: ReportRow[],
) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = currentTenant().name;
  const ws = wb.addWorksheet(title.slice(0, 31), { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = columns.map((c) => ({
    header: c.label,
    key: c.key,
    width: c.type === "number" ? 12 : c.type === "date" || c.type === "money" ? 14 : 22,
    ...(c.type === "money" ? { style: { numFmt: "#,##0.00" } } : {}),
    ...(c.type === "date" ? { style: { numFmt: "dd-mmm-yyyy" } } : {}),
  }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows)
    ws.addRow(
      columns.map((c) => {
        const v = r[c.key] ?? null;
        return c.type === "date" && typeof v === "string" ? new Date(`${v}T00:00:00Z`) : v;
      }),
    );
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  const info = wb.addWorksheet("About this file");
  info.getColumn(1).width = 18;
  info.getColumn(2).width = 60;
  for (const line of about) info.addRow(line);
  info.getColumn(1).font = { bold: true };
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
