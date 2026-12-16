// Reports: pick one, narrow it down, read it here or download it. The columns come from the server.
import { offered } from "@crm/shared/records";
import { type ReportColumn, type ReportKey, type ReportRow, reportsFor } from "@crm/shared/reports";
import { addDays, todayIst } from "@crm/shared/time";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Download, FileSpreadsheet } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { EmptyState, Panel, Skeleton } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { FilterBar } from "@/features/dashboard/filter-bar";
import { asQuery } from "@/features/dashboard/queries";
import { api, call, errorMessage } from "@/lib/api";
import { can, useMe } from "@/lib/auth";
import { useSetup } from "@/lib/setup";
import { cn, formatDay, formatMoney } from "@/lib/utils";

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
/** The quick choices above the two date boxes. */
function ranges() {
  const today = todayIst();
  const lastMonthEnd = addDays(monthStart(today), -1);
  return [
    { value: "today", label: "Today", from: today, to: today },
    { value: "week", label: "7 days", from: addDays(today, -6), to: today },
    { value: "month", label: "This month", from: monthStart(today), to: today },
    { value: "last", label: "Last month", from: monthStart(lastMonthEnd), to: lastMonthEnd },
  ] as const;
}

export function ReportsPage() {
  const me = useMe();
  const search = useSearch({ from: "/_app/reports" });
  const navigate = useNavigate({ from: "/reports" });
  const config = useSetup("case");
  const allowed = reportsFor(me.grants);
  const def = allowed.find((r) => r.key === search.report) ?? allowed[0];
  const quick = ranges();
  const from = search.from ?? quick[2].from;
  const to = search.to ?? quick[2].to;
  // Only the filters this report knows; the others stay in the address for the next one.
  const asked = def && {
    place: search.place,
    person: search.person,
    ...(def.noDates ? {} : { from, to }),
    ...(def.recovery ? { lender: search.lender, priority: search.priority } : {}),
    ...(def.stage ? { stage: search.stage } : {}),
    ...(def.statuses?.some((s) => s.value === search.status) ? { status: search.status } : {}),
    ...(def.outcome ? { outcome: search.outcome } : {}),
  };
  const query = asQuery(asked ?? {});
  const { data, error, isPlaceholderData } = useQuery({
    queryKey: ["cases", "reports", def?.key, query],
    queryFn: () => call(api.reports[":key"].$get({ param: { key: def!.key as ReportKey }, query })),
    enabled: !!def,
    placeholderData: keepPreviousData,
  });
  const set = (patch: Partial<typeof search>) =>
    navigate({ search: (s) => ({ ...s, ...patch }), replace: true });

  if (!def)
    return (
      <Panel>
        <EmptyState title="No reports for your role">
          Reports are about other people's work. Your role shows you your own.
        </EmptyState>
      </Panel>
    );
  const box = "w-[calc(50%-0.25rem)] sm:w-44";
  return (
    <>
      <PageHeader
        title="Reports"
        subtitle={def.hint}
        actions={can(me, "reports.export") && <Downloads report={def.key} query={query} />}
      />
      <div className="grid gap-3">
        <Select
          aria-label="Report"
          className="sm:hidden"
          value={def.key}
          onChange={(e) => set({ report: e.target.value })}
          options={allowed.map((r) => ({ value: r.key, label: r.label }))}
        />
        <Segmented
          label="Report"
          className="hidden justify-self-start sm:inline-flex"
          value={def.key}
          onChange={(report) => set({ report })}
          options={allowed.map((r) => ({ value: r.key, label: r.label }))}
        />
        {!def.noDates && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Segmented
              size="sm"
              label="Dates"
              value={quick.find((r) => r.from === from && r.to === to)?.value ?? ("" as "today")}
              onChange={(v) => {
                const r = quick.find((x) => x.value === v)!;
                set({ from: r.from, to: r.to });
              }}
              options={quick.map((r) => ({ value: r.value, label: r.label }))}
            />
            <Input
              type="date"
              aria-label="From"
              className={box}
              value={from}
              max={to}
              onChange={(e) => e.target.value && set({ from: e.target.value, to })}
            />
            <Input
              type="date"
              aria-label="To"
              className={box}
              value={to}
              min={from}
              onChange={(e) => e.target.value && set({ from, to: e.target.value })}
            />
          </div>
        )}
        <FilterBar value={search} onChange={set} recovery={!!def.recovery}>
          {def.statuses && (
            <Select
              aria-label="Status"
              className={box}
              value={search.status ?? ""}
              onChange={(e) => set({ status: e.target.value || undefined })}
              placeholder="Any status"
              options={def.statuses}
            />
          )}
          {def.stage && (
            <Select
              aria-label="Stage"
              className={box}
              value={search.stage ?? ""}
              onChange={(e) => set({ stage: e.target.value || undefined })}
              placeholder="Any stage"
              options={config.stages.map((s) => ({ value: s.key, label: s.label }))}
            />
          )}
          {def.outcome && (
            <Select
              aria-label="Outcome"
              className={box}
              value={search.outcome ?? ""}
              onChange={(e) => set({ outcome: e.target.value || undefined })}
              placeholder="Any outcome"
              options={[
                ...offered(config.lists.visitOutcomes, null),
                ...offered(config.lists.failReasons, null).filter(
                  (o) => !config.lists.visitOutcomes.some((x) => x.key === o.value),
                ),
              ]}
            />
          )}
        </FilterBar>

        {error && !data ? (
          <Panel>
            <EmptyState title="Couldn't make this report">{errorMessage(error)}</EmptyState>
          </Panel>
        ) : !data ? (
          <Skeleton className="h-80" />
        ) : (
          <Panel className={cn("overflow-hidden transition-opacity", isPlaceholderData && "opacity-60")}>
            <p className="border-b border-line px-4 py-2 text-[12.5px] text-soft">
              {data.more
                ? `The first ${data.rows.length} rows. ${can(me, "reports.export") ? "Download it for all of them." : "Narrow it down to see the rest."}`
                : `${data.rows.length} ${data.rows.length === 1 ? "row" : "rows"}`}
            </p>
            {data.rows.length ? (
              <ReportTable columns={data.columns} rows={data.rows} />
            ) : (
              <EmptyState icon={<FileSpreadsheet />} title="Nothing for these filters" />
            )}
          </Panel>
        )}
      </div>
    </>
  );
}

const right = (c: ReportColumn) => c.type === "number" || c.type === "money";

function ReportTable({ columns, rows }: { columns: ReportColumn[]; rows: ReportRow[] }) {
  return (
    <div className="max-h-[70dvh] overflow-auto">
      <table className="w-full text-[13px]">
        <thead className="sticky top-0 z-10 bg-panel shadow-[0_1px_0_var(--line)]">
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                className={cn(
                  "whitespace-nowrap px-3 py-2 text-[12px] font-semibold text-faint",
                  right(c) ? "text-right" : "text-left",
                )}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, i) => (
            // Rows have no id of their own and the table is never reordered.
            <tr key={i} className="align-top hover:bg-panel-tint">
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={cn("px-3 py-2", right(c) ? "tabular whitespace-nowrap text-right" : "max-w-72")}
                >
                  <Cell column={c} row={r} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Cell({ column: c, row }: { column: ReportColumn; row: ReportRow }) {
  const v = row[c.key];
  if (v === null || v === undefined || v === "") return <span className="text-faint">—</span>;
  const text =
    c.type === "date"
      ? formatDay(String(v), { weekday: undefined })
      : c.type === "money"
        ? formatMoney(Number(v))
        : typeof v === "number"
          ? v.toLocaleString("en-IN")
          : v;
  const target = c.link === "visit" ? row.visitId : c.link === "case" ? row.caseId : null;
  if (target)
    return (
      <Link
        to={c.link === "visit" ? "/cases/visits/$id" : "/cases/$id"}
        params={{ id: String(target) }}
        className="whitespace-nowrap font-semibold text-link hover:underline"
      >
        {text}
      </Link>
    );
  // Short values stay on one line; long notes wrap in a column wide enough to read.
  const short = String(text).length <= 30;
  return <span className={cn("block break-words", short ? "whitespace-nowrap" : "min-w-56")}>{text}</span>;
}

function Downloads({ report, query }: { report: string; query: Record<string, string> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const get = async (format: "xlsx" | "csv") => {
    setBusy(format);
    try {
      const res = await fetch(`/api/reports/${report}/file?${new URLSearchParams({ ...query, format })}`);
      if (!res.ok) throw new Error((await res.json()).error?.message ?? "The file could not be made.");
      const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1];
      saveFile(await res.blob(), name ? decodeURIComponent(name) : `report.${format}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Button loading={busy === "xlsx"} onClick={() => get("xlsx")}>
        <Download /> Excel
      </Button>
      <Button variant="secondary" loading={busy === "csv"} onClick={() => get("csv")}>
        CSV
      </Button>
    </>
  );
}

export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
