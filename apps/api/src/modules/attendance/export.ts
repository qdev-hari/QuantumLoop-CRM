// The monthly register as an Excel workbook, for payroll.
import { CODE_LEGEND, DAY_STATUS, dayCode, hoursLabel } from "@crm/shared/attendance";
import type { Ids } from "../../lib/scope";
import { currentTenant } from "../../tenancy/context";
import { register } from "./service";

const FILLS: Partial<Record<string, string>> = {
  present: "FFD9F2E3",
  wfh_approved: "FFDCE8FB",
  wfh_pending: "FFFDF0D5",
  leave: "FFFBDCDC",
  on_leave: "FFFDE5D2",
  absent: "FFFBDCDC",
  holiday: "FFE9E2FB",
  holiday_worked: "FFE9E2FB",
  weekly_off: "FFF0F0F0",
};

export async function registerWorkbook(month: string, only: Ids = null) {
  const data = await register(month, new Date(), only);
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = currentTenant().name;
  const ws = wb.addWorksheet(`Attendance ${month}`, { views: [{ state: "frozen", xSplit: 1, ySplit: 1 }] });

  const totals = ["Present", "WFH", "Leave", "Absent", "Holidays", "Worked on holidays", "Hours"];
  ws.addRow(["Name", ...data.dates.map((d) => Number(d.slice(8))), ...totals]);
  ws.getRow(1).font = { bold: true };
  ws.getColumn(1).width = 26;
  for (let i = 0; i < data.dates.length; i += 1) ws.getColumn(i + 2).width = 4.5;
  for (let i = 0; i < totals.length; i += 1) ws.getColumn(data.dates.length + 2 + i).width = i === 6 ? 10 : 9;

  for (const p of data.people) {
    const t = p.totals;
    const row = ws.addRow([
      p.name,
      ...p.days.map((d) => dayCode(d.status, d.leaveType)),
      t.present,
      t.wfh,
      t.leave,
      t.absent,
      t.holidays,
      t.holidayWorked,
      hoursLabel(t.minutes),
    ]);
    p.days.forEach((d, i) => {
      const cell = row.getCell(i + 2);
      cell.alignment = { horizontal: "center" };
      const fill = FILLS[d.status];
      if (fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
      const label = DAY_STATUS[d.status].label;
      if (label) cell.note = d.missedPunchOut ? `${label} · missed punch-out` : label;
    });
  }

  ws.addRow([]);
  ws.addRow([CODE_LEGEND]);
  const holidays = Object.entries(data.holidays);
  if (holidays.length)
    ws.addRow([`Holidays: ${holidays.map(([d, n]) => `${Number(d.slice(8))} ${n}`).join(", ")}`]);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}
