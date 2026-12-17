// Choosing the case a task is about.
import { useQuery } from "@tanstack/react-query";
import { Briefcase, ChevronDown, Search, X } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { Input } from "@/components/ui/field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/menu";
import { casesQuery } from "@/features/cases/queries";
import { useNames } from "@/lib/setup";

export type PickedCase = { id: number; number: string; borrowerName: string | null };

export function CasePicker({
  value,
  onChange,
}: {
  value: PickedCase | null;
  onChange: (next: PickedCase | null) => void;
}) {
  const names = useNames("case");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const term = useDeferredValue(q.trim());
  const { data } = useQuery({ ...casesQuery({ q: term || undefined }), enabled: open });
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-control border border-line-strong bg-panel px-2.5 text-left text-[13px] hover:border-soft"
            aria-label={value ? `${names.One} ${value.number}. Change` : `Link a ${names.one}`}
          >
            <Briefcase className="size-4 shrink-0 text-faint" aria-hidden />
            <span className={value ? "min-w-0 truncate" : "text-faint"}>
              {value ? [value.number, value.borrowerName].filter(Boolean).join(" · ") : `No ${names.one}`}
            </span>
            <ChevronDown className="ml-auto size-4 shrink-0 text-faint" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] p-2">
          <label className="relative mb-2 flex items-center">
            <Search className="pointer-events-none absolute left-2.5 size-4 text-faint" aria-hidden />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Name, phone or reference"
              aria-label={`Find a ${names.one}`}
              className="h-9 pl-8"
            />
          </label>
          <div className="max-h-64 overflow-y-auto">
            {data?.items.slice(0, 20).map((c) => (
              <button
                key={c.id}
                type="button"
                className="block w-full min-w-0 rounded-md px-2 py-1.5 text-left hover:bg-panel-tint"
                onClick={() => {
                  onChange({ id: c.id, number: c.number, borrowerName: c.borrowerName });
                  setOpen(false);
                }}
              >
                <span className="block truncate text-[13.5px] font-semibold">{c.borrowerName}</span>
                <span className="block truncate text-[12px] text-soft">
                  {c.number} · {c.lenderName}
                </span>
              </button>
            ))}
            {data && !data.items.length && <p className="px-2 py-3 text-[13px] text-soft">None found.</p>}
          </div>
        </PopoverContent>
      </Popover>
      {value && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="grid size-9 shrink-0 place-items-center rounded-control text-faint hover:bg-panel-tint hover:text-ink"
          aria-label={`Unlink ${value.number}`}
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}
