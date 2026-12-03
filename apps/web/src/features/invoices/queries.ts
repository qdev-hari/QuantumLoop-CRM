import type { QueryClient } from "@tanstack/react-query";
import { queryOptions } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { api, call } from "@/lib/api";
import { meQuery } from "@/lib/auth";

export type InvoiceListSearch = { q?: string; page?: number };

const fetchInvoices = (s: InvoiceListSearch) =>
  call(api.invoices.$get({ query: { q: s.q || undefined, page: s.page ? String(s.page) : undefined } }));
const fetchInvoice = (id: number) => call(api.invoices[":id"].$get({ param: { id: String(id) } }));
const fetchNextNumber = () => call(api.invoices["next-number"].$get());
const fetchSettings = () => call(api.settings.company.$get());
const fetchCompanyOptions = () => call(api.companies.options.$get());
export const fetchCompanyContacts = (id: number) =>
  call(api.companies[":id"].contacts.$get({ param: { id: String(id) } }));

export const invoicesQuery = (s: InvoiceListSearch) =>
  queryOptions({ queryKey: ["invoices", "list", s.q ?? "", s.page ?? 1], queryFn: () => fetchInvoices(s) });
export const invoiceQuery = (id: number) =>
  queryOptions({ queryKey: ["invoices", "detail", id], queryFn: () => fetchInvoice(id) });
export const nextNumberQuery = queryOptions({
  queryKey: ["invoices", "next-number"],
  queryFn: fetchNextNumber,
  staleTime: 0,
});
export const settingsQuery = queryOptions({ queryKey: ["settings", "company"], queryFn: fetchSettings });
export const companyOptionsQuery = queryOptions({
  queryKey: ["companies", "options"],
  queryFn: fetchCompanyOptions,
});

export type InvoiceList = Awaited<ReturnType<typeof fetchInvoices>>;
export type InvoiceRow = InvoiceList["items"][number];
export type InvoiceDetail = Awaited<ReturnType<typeof fetchInvoice>>;
export type CompanySettings = Awaited<ReturnType<typeof fetchSettings>>["settings"];
export type CompanyOption = Awaited<ReturnType<typeof fetchCompanyOptions>>["items"][number];

/** Route guard: invoices and settings need the Invoices module (the server refuses everyone else). */
export async function requireManager({ context }: { context: { queryClient: QueryClient } }) {
  const me = await context.queryClient.ensureQueryData(meQuery);
  if (!me.user?.modules.includes("invoices")) throw redirect({ to: "/" });
}

export const pdfUrl = (id: number, inline = false) => `/api/invoices/${id}/pdf${inline ? "?inline=1" : ""}`;
