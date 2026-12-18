import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, FileText, Plus, Search, Settings2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel } from "@/components/ui/display";
import { Input } from "@/components/ui/field";
import { cn, plural } from "@/lib/utils";
import { listDate, money, shortCreated } from "./money";
import { type InvoiceListSearch, type InvoiceRow, invoicesQuery } from "./queries";

function BalanceBadge({ balance }: { balance: number }) {
  if (balance <= 0.004) return <Badge tone="success">Paid</Badge>;
  return <span className="tabular font-semibold text-warning">{money(balance)}</span>;
}

export function InvoicesPage({ search }: { search: InvoiceListSearch }) {
  const navigate = useNavigate({ from: "/invoices/" });
  const { data, isFetching } = useQuery({ ...invoicesQuery(search), placeholderData: keepPreviousData });
  const [term, setTerm] = useState(search.q ?? "");

  // Keep the search box and the URL in step, debounced.
  useEffect(() => {
    const value = term.trim();
    if (value === (search.q ?? "")) return;
    const t = setTimeout(() => navigate({ search: { q: value || undefined }, replace: true }), 250);
    return () => clearTimeout(t);
  }, [term, search.q, navigate]);

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const page = data?.page ?? 1;
  const pages = Math.max(1, Math.ceil(total / (data?.pageSize ?? 50)));

  return (
    <>
      <PageHeader
        title="Invoices"
        subtitle="Create and download tax invoices using saved company contacts."
        actions={
          <>
            <Button variant="secondary" asChild>
              <Link to="/settings/company">
                <Settings2 /> <span className="hidden sm:inline">Invoice settings</span>
                <span className="sm:hidden">Settings</span>
              </Link>
            </Button>
            <Button asChild>
              <Link to="/invoices/new">
                <Plus /> New invoice
              </Link>
            </Button>
          </>
        }
      />

      <div className="mb-4 flex min-w-0 flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-64 sm:max-w-md">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            type="search"
            aria-label="Search invoices"
            placeholder="Search number or company"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            className="pl-9 pr-9"
          />
          {term && (
            <button
              type="button"
              onClick={() => setTerm("")}
              aria-label="Clear search"
              className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-control text-soft hover:bg-panel-tint hover:text-ink"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
        <p
          className={cn("text-[13px] text-soft transition-opacity", isFetching && "opacity-60")}
          aria-live="polite"
        >
          {plural(total, "invoice")}
          {search.q ? ` matching "${search.q}"` : ""}
        </p>
      </div>

      <Panel className={cn("overflow-hidden transition-opacity", isFetching && "opacity-80")}>
        {items.length === 0 ? (
          <EmptyState
            icon={<FileText />}
            title={search.q ? "No invoices match that search" : "No invoices yet"}
            action={
              search.q ? (
                <Button variant="secondary" onClick={() => setTerm("")}>
                  Clear search
                </Button>
              ) : (
                <Button asChild>
                  <Link to="/invoices/new">
                    <Plus /> New invoice
                  </Link>
                </Button>
              )
            }
          >
            {search.q
              ? "Try a different number or company name."
              : "Your first invoice will be numbered automatically."}
          </EmptyState>
        ) : (
          <>
            <InvoiceTable items={items} />
            <InvoiceCards items={items} />
          </>
        )}
      </Panel>

      {pages > 1 && (
        <nav className="mt-4 flex items-center justify-end gap-2" aria-label="Pages">
          <span className="mr-1 text-[13px] text-soft">
            Page {page} of {pages}
          </span>
          <Button
            variant="secondary"
            size="icon"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => navigate({ search: (s) => ({ ...s, page: page - 1 > 1 ? page - 1 : undefined }) })}
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="secondary"
            size="icon"
            aria-label="Next page"
            disabled={page >= pages}
            onClick={() => navigate({ search: (s) => ({ ...s, page: page + 1 }) })}
          >
            <ChevronRight />
          </Button>
        </nav>
      )}
    </>
  );
}

/**
 * Tablet and up. Every column is as wide as what it holds and Bill to takes the rest, so nothing is cut
 * short while there is room. Columns appear as the page widens (it narrows again where the sidebar
 * comes in at 901px).
 */
function InvoiceTable({ items }: { items: InvoiceRow[] }) {
  const th =
    "whitespace-nowrap px-4 py-2.5 text-left text-[12px] font-bold uppercase tracking-wide text-faint";
  const date = "hidden md:table-cell nav:hidden lg:table-cell";
  return (
    <table className="hidden w-full text-[14px] sm:table">
      <thead className="border-b border-line bg-panel-tint">
        <tr>
          <th className={th}>Invoice</th>
          <th className={cn(th, date)}>Date</th>
          <th className={th}>Bill to</th>
          <th className={cn(th, "text-right")}>Total</th>
          <th className={cn(th, "hidden text-right xl:table-cell")}>Received</th>
          <th className={cn(th, "text-right")}>Balance</th>
          <th className={cn(th, "hidden 2xl:table-cell")}>Created</th>
        </tr>
      </thead>
      <AnimatedList as="tbody" className="divide-y divide-line">
        {items.map((i) => (
          <ListItem key={i.id} as="tr" className="group relative transition-colors hover:bg-panel-tint">
            <td className="whitespace-nowrap px-4 py-3 font-bold">
              <Link
                to="/invoices/$id"
                params={{ id: String(i.id) }}
                className="after:absolute after:inset-0 focus-visible:outline-none group-focus-within:text-accent"
                style={{ viewTransitionName: `invoice-${i.id}` }}
              >
                {i.invoiceNo}
              </Link>
            </td>
            <td
              className={cn("whitespace-nowrap px-4 py-3 text-soft", date)}
              title={i.invoiceDate ?? undefined}
            >
              {listDate(i.invoiceDate)}
            </td>
            <td className="w-full max-w-0 px-4 py-3">
              <div className="truncate">{i.billName}</div>
              {i.companyName && i.companyName !== i.billName && (
                <div className="truncate text-[12.5px] text-faint">{i.companyName}</div>
              )}
            </td>
            <td className="tabular whitespace-nowrap px-4 py-3 text-right font-semibold">
              {money(i.totalAmount)}
            </td>
            <td className="tabular hidden whitespace-nowrap px-4 py-3 text-right text-soft xl:table-cell">
              {money(i.receivedAmount)}
            </td>
            <td className="whitespace-nowrap px-4 py-3 text-right">
              <BalanceBadge balance={i.balance} />
            </td>
            <td className="hidden whitespace-nowrap px-4 py-3 text-soft 2xl:table-cell">
              {shortCreated(i.createdAt)}
            </td>
          </ListItem>
        ))}
      </AnimatedList>
    </table>
  );
}

/** Phones: stacked cards. */
function InvoiceCards({ items }: { items: InvoiceRow[] }) {
  return (
    <AnimatedList className="divide-y divide-line sm:hidden">
      {items.map((i) => (
        <ListItem key={i.id}>
          <Link
            to="/invoices/$id"
            params={{ id: String(i.id) }}
            className="block min-h-10 px-4 py-3 active:bg-panel-tint"
          >
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <span className="truncate font-bold" style={{ viewTransitionName: `invoice-m-${i.id}` }}>
                {i.invoiceNo}
              </span>
              <span className="tabular shrink-0 font-semibold">{money(i.totalAmount)}</span>
            </div>
            <div className="mt-0.5 flex min-w-0 items-center justify-between gap-3 text-[13px]">
              <span className="truncate text-soft">{i.billName}</span>
              <span className="shrink-0">
                <BalanceBadge balance={i.balance} />
              </span>
            </div>
            <div className="mt-1 flex min-w-0 flex-wrap gap-x-3 text-[12.5px] text-faint">
              <span>{listDate(i.invoiceDate)}</span>
              {i.receivedAmount > 0 && <span>Received {money(i.receivedAmount)}</span>}
            </div>
          </Link>
        </ListItem>
      ))}
    </AnimatedList>
  );
}
