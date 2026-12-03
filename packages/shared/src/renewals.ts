// Renewals: the recurring services clients pay for (domains, hosting, email, AMC…).
import { addDays, daysBetween, daysInMonth } from "./time";

export const RENEWAL_TYPES = [
  { key: "domain", label: "Domain", leadDays: [60, 30, 15, 7, 1] },
  { key: "hosting", label: "Hosting", leadDays: [30, 15, 7] },
  { key: "email", label: "Email", leadDays: [30, 15, 7] },
  { key: "amc", label: "AMC", leadDays: [45, 30, 15] },
  { key: "ssl", label: "SSL", leadDays: [30, 15, 7] },
  { key: "other", label: "Other", leadDays: [30, 7] },
] as const;
export type RenewalType = (typeof RENEWAL_TYPES)[number]["key"];
export const RENEWAL_TYPE_KEYS = RENEWAL_TYPES.map((t) => t.key) as RenewalType[];
export const renewalTypeLabel = (key: string) => RENEWAL_TYPES.find((t) => t.key === key)?.label ?? key;

/** Who the service is bought from. Free text is allowed; these are the suggestions. */
export const RENEWAL_VENDORS = [
  "Hostinger",
  "ResellerClub",
  "Google",
  "Microsoft",
  "GoDaddy",
  "In-house",
] as const;

export const RENEWAL_CYCLES = [
  { months: 1, label: "Monthly" },
  { months: 3, label: "Quarterly" },
  { months: 6, label: "Half-yearly" },
  { months: 12, label: "Yearly" },
  { months: 24, label: "Every 2 years" },
  { months: 36, label: "Every 3 years" },
] as const;
export const RENEWAL_CYCLE_MONTHS = RENEWAL_CYCLES.map((c) => c.months) as number[];
export const renewalCycleLabel = (months: number) =>
  RENEWAL_CYCLES.find((c) => c.months === months)?.label ?? `Every ${months} months`;

export const SERVICE_STATUSES = ["active", "paused", "cancelled"] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

/**
 * Where one renewal stands. The first four are steps a person moves through in any order;
 * "renewed" and "not_renewing" close it.
 */
export const CYCLE_STEPS = [
  { key: "upcoming", label: "Upcoming" },
  { key: "contacted", label: "Client contacted" },
  { key: "invoiced", label: "Invoice sent" },
  { key: "paid", label: "Paid" },
] as const;
export type CycleStep = (typeof CYCLE_STEPS)[number]["key"];
export const CYCLE_STEP_KEYS = CYCLE_STEPS.map((s) => s.key) as CycleStep[];
export type CycleStatus = CycleStep | "renewed" | "not_renewing";
export const cycleStatusLabel = (key: string) =>
  key === "renewed"
    ? "Renewed"
    : key === "not_renewing"
      ? "Not renewing"
      : (CYCLE_STEPS.find((s) => s.key === key)?.label ?? key);

/** The same day `months` later; the 31st falls on the last day of a shorter month. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const day = Math.min(d, daysInMonth(year, month));
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export type RenewalBucket = "overdue" | "week" | "month" | "quarter" | "later";
export const RENEWAL_BUCKETS: Array<{ key: RenewalBucket; label: string }> = [
  { key: "overdue", label: "Overdue" },
  { key: "week", label: "Next 7 days" },
  { key: "month", label: "Next 30 days" },
  { key: "quarter", label: "Next 90 days" },
  { key: "later", label: "Later" },
];

export function renewalBucket(due: string, today: string): RenewalBucket {
  const left = daysBetween(today, due);
  if (left < 0) return "overdue";
  if (left <= 7) return "week";
  if (left <= 30) return "month";
  if (left <= 90) return "quarter";
  return "later";
}

/** "in 12 days", "today", "5 days overdue" */
export function dueLabel(due: string, today: string): string {
  const left = daysBetween(today, due);
  if (left === 0) return "Due today";
  if (left === 1) return "Due tomorrow";
  if (left > 1) return `Due in ${left} days`;
  return left === -1 ? "1 day overdue" : `${-left} days overdue`;
}

/** Every date a service falls due inside [from, to], counting on from its next due date. */
export function occurrencesBetween(nextDue: string, cycleMonths: number, from: string, to: string): string[] {
  const out: string[] = [];
  for (let i = 0, date = nextDue; date <= to && i < 400; i += 1, date = addMonths(nextDue, cycleMonths * i))
    if (date >= from) out.push(date);
  return out;
}

export { addDays };
