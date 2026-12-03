import { type CycleStatus, cycleStatusLabel, type RenewalType } from "@crm/shared/renewals";
import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

export type RenewalFilters = {
  type?: string;
  ownerId?: number;
  companyId?: number;
  status?: string;
  q?: string;
};

const fetchRenewals = (f: RenewalFilters) =>
  call(
    api.renewals.$get({
      query: {
        ...(f.type ? { type: f.type } : {}),
        ...(f.ownerId ? { ownerId: String(f.ownerId) } : {}),
        ...(f.companyId ? { companyId: String(f.companyId) } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.q ? { q: f.q } : {}),
      },
    }),
  );
const fetchCalendar = (month: string) => call(api.renewals.calendar.$get({ query: { month } }));
const fetchOptions = () => call(api.renewals.options.$get());
const fetchRenewal = (id: number) => call(api.renewals[":id"].$get({ param: { id: String(id) } }));

export type Renewal = Awaited<ReturnType<typeof fetchRenewals>>["items"][number];
export type CalendarItem = Awaited<ReturnType<typeof fetchCalendar>>["items"][number];
export type RenewalOptions = Awaited<ReturnType<typeof fetchOptions>>;
export type RenewalDetail = Awaited<ReturnType<typeof fetchRenewal>>;

export const RENEWALS_KEY = ["renewals"] as const;
export const renewalsQuery = (f: RenewalFilters) =>
  queryOptions({ queryKey: ["renewals", "list", f], queryFn: () => fetchRenewals(f), staleTime: 15_000 });
export const calendarQuery = (month: string) =>
  queryOptions({ queryKey: ["renewals", "calendar", month], queryFn: () => fetchCalendar(month) });
export const renewalOptionsQuery = queryOptions({
  queryKey: ["renewals", "options"],
  queryFn: fetchOptions,
  staleTime: 60_000,
});
export const renewalQuery = (id: number) =>
  queryOptions({ queryKey: ["renewals", "detail", id], queryFn: () => fetchRenewal(id) });

export const TYPE_TONES: Record<
  RenewalType,
  "blue" | "violet" | "orange" | "success" | "accent" | "neutral"
> = {
  domain: "blue",
  hosting: "violet",
  email: "orange",
  amc: "success",
  ssl: "accent",
  other: "neutral",
};

export function cycleTone(
  status: CycleStatus | string,
): "neutral" | "warning" | "blue" | "success" | "danger" {
  if (status === "contacted") return "warning";
  if (status === "invoiced") return "blue";
  if (status === "paid" || status === "renewed") return "success";
  if (status === "not_renewing") return "danger";
  return "neutral";
}
export { cycleStatusLabel };

/** The form's values; amounts stay text until saved. */
export type RenewalForm = {
  companyId: number | null;
  type: string;
  name: string;
  vendor: string;
  quantity: string;
  cycleMonths: number;
  startDate: string;
  nextDue: string;
  clientPrice: string;
  vendorCost: string;
  vendorAutoRenew: boolean;
  ownerId: number | null;
  notes: string;
  status: string;
};

export function formPayload(f: RenewalForm, manager: boolean) {
  return {
    companyId: f.companyId,
    type: f.type,
    name: f.name,
    vendor: f.vendor,
    quantity: f.quantity,
    cycleMonths: f.cycleMonths,
    startDate: f.startDate,
    nextDue: f.nextDue,
    clientPrice: f.clientPrice,
    // Only managers see or set our cost; leaving it out keeps the saved value.
    ...(manager ? { vendorCost: f.vendorCost } : {}),
    vendorAutoRenew: f.vendorAutoRenew,
    ownerId: f.ownerId,
    notes: f.notes,
  };
}
