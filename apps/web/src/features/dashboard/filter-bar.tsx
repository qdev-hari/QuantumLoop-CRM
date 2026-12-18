// Branch, person, lender, priority and day: shared by the dashboard and the reports.
import { offered } from "@crm/shared/records";
import { todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { useMe } from "@/lib/auth";
import { useSetup } from "@/lib/setup";
import { type DashboardFilters, filterOptionsQuery } from "./queries";

export function FilterBar({
  value,
  onChange,
  recovery = true,
  children,
}: {
  value: DashboardFilters;
  onChange: (patch: DashboardFilters) => void;
  /** Offer lender and priority, which only mean something for cases. */
  recovery?: boolean;
  children?: React.ReactNode;
}) {
  const me = useMe();
  const { data } = useQuery(filterOptionsQuery);
  const priority = useSetup("case").fields.find((f) => f.key === "priority" && !f.hidden);
  const cases = recovery && me.modules.includes("cases");
  if (!data) return null;
  const size = "w-[calc(50%-0.25rem)] sm:w-44";
  const on = value.day || value.place || value.person || value.lender || value.priority;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {children}
      {data.branches.length > 1 && (
        <Select
          aria-label="Branch or region"
          className={size}
          value={value.place ?? ""}
          onChange={(e) => onChange({ place: e.target.value || undefined })}
          placeholder="All branches"
          options={[
            ...data.branches.map((b) => ({ value: `b:${b.id}`, label: b.name })),
            ...data.regions.map((r) => ({ value: `r:${r}`, label: `Region: ${r}` })),
          ]}
        />
      )}
      {data.people.length > 1 && (
        <Select
          aria-label="Person or team"
          className={size}
          value={value.person ?? ""}
          onChange={(e) => onChange({ person: e.target.value || undefined })}
          placeholder="Everyone"
          options={[
            ...data.teams.map((p) => ({ value: `team:${p.id}`, label: `${p.name}'s team` })),
            ...data.people.map((p) => ({ value: String(p.id), label: p.name })),
          ]}
        />
      )}
      {cases && data.lenders.length > 1 && (
        <Select
          aria-label="Lender"
          className={size}
          value={String(value.lender ?? "")}
          onChange={(e) => onChange({ lender: Number(e.target.value) || undefined })}
          placeholder="All lenders"
          options={data.lenders.map((l) => ({ value: String(l.id), label: l.name }))}
        />
      )}
      {cases && priority && (
        <Select
          aria-label={priority.label}
          className={size}
          value={value.priority ?? ""}
          onChange={(e) => onChange({ priority: e.target.value || undefined })}
          placeholder={`${priority.label}: all`}
          options={offered(priority.options, value.priority)}
        />
      )}
      {on && (
        <Button
          variant="ghost"
          size="lg"
          onClick={() =>
            onChange({
              day: undefined,
              place: undefined,
              person: undefined,
              lender: undefined,
              priority: undefined,
            })
          }
        >
          <X /> Clear
        </Button>
      )}
    </div>
  );
}

export function DayInput({ value, onChange }: { value?: string; onChange: (day?: string) => void }) {
  return (
    <Input
      type="date"
      aria-label="Day"
      className="w-[calc(50%-0.25rem)] sm:w-40"
      value={value ?? todayIst()}
      onChange={(e) => onChange(e.target.value && e.target.value !== todayIst() ? e.target.value : undefined)}
    />
  );
}
