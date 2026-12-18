import type { PlatformType } from "@crm/api/src/platform/routes";
import { shortDate } from "@crm/shared/time";
import { queryOptions } from "@tanstack/react-query";
import { hc } from "hono/client";
import type { Tone } from "@/components/ui/display";
import { call, send } from "@/lib/api";

/**
 * Is this the super admin site? It runs at admin.<the platform's domain>, but a company may have a domain of
 * its own that also starts with "admin.", so the name alone does not say. The server knows: only the super
 * admin site answers at /api/platform, and a company's address says "not found" there.
 */
export async function isAdminSite(
  hostname = window.location.hostname,
  ask: () => Promise<number> = async () =>
    (await fetch("/api/platform/me", { credentials: "same-origin" })).status,
): Promise<boolean> {
  if (!hostname.startsWith("admin.")) return false;
  try {
    return (await ask()) !== 404;
  } catch {
    // No connection: whichever app is shown will say so. The name is the best guess there is.
    return true;
  }
}

export const platform = hc<PlatformType>("/api/platform", {
  init: { credentials: "same-origin" },
  fetch: send,
});

const fetchMe = () => call(platform.me.$get());
const fetchTenants = () => call(platform.tenants.$get());
const fetchTenant = (id: number) => call(platform.tenants[":id"].$get({ param: { id: String(id) } }));
const fetchAdmins = () => call(platform.admins.$get());
const fetchOverview = () => call(platform.overview.$get());
const fetchPlans = () => call(platform.plans.$get());
const fetchPayments = () => call(platform.payments.$get());
const fetchAnnouncements = () => call(platform.announcements.$get());
const fetchHelp = (status?: "open" | "answered" | "closed") =>
  call(platform.help.$get({ query: status ? { status } : {} }));
const fetchHelpOne = (id: number) => call(platform.help[":id"].$get({ param: { id: String(id) } }));
const fetchAccount = () => call(platform.account.$get());

export type AuditFilter = {
  q: string;
  tenantId: string;
  adminId: string;
  from: string;
  to: string;
  page: number;
};
const auditParams = (f: AuditFilter) =>
  Object.fromEntries(
    Object.entries({ ...f, page: String(f.page) }).filter(([, v]) => v !== "" && v !== "1"),
  ) as Record<string, string>;
const fetchAudit = (f: AuditFilter) => call(platform.audit.$get({ query: auditParams(f) }));
export const auditFileUrl = (f: AuditFilter) =>
  `/api/platform/audit/file?${new URLSearchParams({ ...auditParams(f), page: "1" })}`;

export const adminMe = queryOptions({ queryKey: ["platform", "me"], queryFn: fetchMe, staleTime: 60_000 });
export const tenantsQuery = queryOptions({ queryKey: ["platform", "tenants"], queryFn: fetchTenants });
export const tenantQuery = (id: number) =>
  queryOptions({ queryKey: ["platform", "tenants", id], queryFn: () => fetchTenant(id) });
export const adminsQuery = queryOptions({ queryKey: ["platform", "admins"], queryFn: fetchAdmins });
export const auditQuery = (f: AuditFilter) =>
  queryOptions({ queryKey: ["platform", "audit", f], queryFn: () => fetchAudit(f) });
export const overviewQuery = queryOptions({ queryKey: ["platform", "overview"], queryFn: fetchOverview });
export const plansQuery = queryOptions({ queryKey: ["platform", "plans"], queryFn: fetchPlans });
export const paymentsQuery = queryOptions({ queryKey: ["platform", "payments"], queryFn: fetchPayments });
export const announcementsQuery = queryOptions({
  queryKey: ["platform", "announcements"],
  queryFn: fetchAnnouncements,
});
export const helpQuery = (status?: "open" | "answered" | "closed") =>
  queryOptions({ queryKey: ["platform", "help", status ?? "all"], queryFn: () => fetchHelp(status) });
export const helpOneQuery = (id: number) =>
  queryOptions({ queryKey: ["platform", "help", "one", id], queryFn: () => fetchHelpOne(id) });
export const accountQuery = queryOptions({ queryKey: ["platform", "account"], queryFn: fetchAccount });

export type Company = Awaited<ReturnType<typeof fetchTenants>>["tenants"][number];
export type CompanyDetail = Awaited<ReturnType<typeof fetchTenant>>;
export type Billing = Company["billing"];
export type PlanRow = Awaited<ReturnType<typeof fetchPlans>>["plans"][number];
export type AnnouncementRow = Awaited<ReturnType<typeof fetchAnnouncements>>["announcements"][number];

/** Everything the super admin site shows changes together, so it is all read again after a change. */
export const PLATFORM = [["platform"]];

export const day = (iso: string | null | undefined) => (iso ? shortDate(iso.slice(0, 10)) : "");
export const megabytes = (bytes: number) =>
  bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;
const wholeRupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
export const rupees = (n: number) => wholeRupees.format(n);
export const perPeriod = (price: number, period: string) =>
  price ? `${rupees(price)} a ${period === "year" ? "year" : "month"}` : "Free";

export const BILLING: Record<Billing["state"], { label: string; tone: Tone }> = {
  none: { label: "No plan", tone: "neutral" },
  free: { label: "Free", tone: "neutral" },
  unpaid: { label: "Not paid yet", tone: "danger" },
  trial: { label: "On trial", tone: "blue" },
  paid: { label: "Paid", tone: "success" },
  due_soon: { label: "Due soon", tone: "warning" },
  overdue: { label: "Overdue", tone: "danger" },
};

/** "Small, ₹1,500 a month · paid until 3 Feb". */
export function billingLine(b: Billing) {
  if (b.state === "none" || b.state === "free") return b.planName ? `${b.planName}, free` : "";
  const plan = b.planName ? `${b.planName}, ${perPeriod(b.price, b.period)}` : perPeriod(b.price, b.period);
  if (!b.dueOn) return `${plan} · not paid yet`;
  const what = b.onTrial ? "trial" : "paid time";
  if (b.state === "overdue") return `${plan} · ${what} ended ${day(b.dueOn)}`;
  return `${plan} · ${b.onTrial ? "trial ends" : "paid until"} ${day(b.dueOn)}`;
}
