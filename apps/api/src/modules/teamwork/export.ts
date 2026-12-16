// Hours per person and project over a date range, as an Excel workbook.
import type { Ids } from "../../lib/scope";
import { currentTenant } from "../../tenancy/context";
import { dayBounds, projectReport, timeByTask } from "./service";

export async function hoursWorkbook(from: string, to: string, now = new Date(), only: Ids = null) {
  const report = await projectReport(null, from, to, now, only);
  // One query over the whole range for the person × project table.
  const rows = await timeByTask(dayBounds(from).start, dayBounds(to).end, now);
  const projectNames = report.projects.map((p) => p.name);
  const cell = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.userId}:${r.projectName ?? "No project"}`;
    cell.set(key, (cell.get(key) ?? 0) + r.seconds);
  }
  const hours = (s: number) => Math.round((s / 3600) * 100) / 100;

  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = currentTenant().name;
  const ws = wb.addWorksheet("Hours by project", { views: [{ state: "frozen", xSplit: 1, ySplit: 1 }] });
  ws.addRow(["Name", ...projectNames, "Total hours"]);
  ws.getRow(1).font = { bold: true };
  ws.getColumn(1).width = 26;
  for (let i = 0; i < projectNames.length + 1; i += 1) ws.getColumn(i + 2).width = 16;
  for (const p of report.people)
    ws.addRow([p.name, ...projectNames.map((n) => hours(cell.get(`${p.id}:${n}`) ?? 0)), hours(p.seconds)]);
  const total = ws.addRow(["Total", ...report.projects.map((p) => hours(p.seconds)), hours(report.seconds)]);
  total.font = { bold: true };

  const daily = wb.addWorksheet("Hours by day", { views: [{ state: "frozen", xSplit: 1, ySplit: 1 }] });
  daily.addRow(["Name", ...report.days, "Total hours"]);
  daily.getRow(1).font = { bold: true };
  daily.getColumn(1).width = 26;
  for (const p of report.people)
    daily.addRow([p.name, ...report.days.map((d) => hours(p.days[d] ?? 0)), hours(p.seconds)]);
  ws.addRow([]);
  ws.addRow([`Task timer hours from ${from} to ${to}.`]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
