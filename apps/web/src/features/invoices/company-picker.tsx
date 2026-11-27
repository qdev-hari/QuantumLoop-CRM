import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Building2, Check, ChevronsUpDown, Search, X } from "lucide-react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { type CompanyOption, companyOptionsQuery } from "./queries";

const itemClass =
  "flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-[14px] data-[selected=true]:bg-panel-tint [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-soft";

/** Searchable list of saved companies (GET /api/companies/options). */
export function CompanyPicker({
  id,
  value,
  label,
  onSelect,
  onClear,
}: {
  id?: string;
  value: number | null;
  label: string;
  onSelect: (c: CompanyOption) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useQuery(companyOptionsQuery);
  const items = data?.items ?? [];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          className="flex h-10 w-full min-w-0 items-center gap-2 rounded-control border border-line-strong bg-panel px-3 text-left text-[14px] transition-[border-color,box-shadow] duration-150 hover:border-soft focus:border-focus focus:outline-none focus:ring-3 focus:ring-focus/20"
        >
          <Building2 className="size-4 shrink-0 text-soft" aria-hidden />
          <span className={cn("min-w-0 flex-1 truncate", !value && "text-faint")}>
            {value ? label || "Saved company" : "Search saved companies…"}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-soft" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(30rem,calc(100vw-1.5rem))] p-0" align="start">
        <Command loop className="flex max-h-[min(24rem,60dvh)] flex-col">
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="size-4 shrink-0 text-faint" aria-hidden />
            <Command.Input
              autoFocus
              placeholder="Type a company name or city…"
              className="h-11 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
            />
          </div>
          <Command.List className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {isLoading ? (
              <Command.Loading>
                <p className="px-3 py-6 text-center text-[13.5px] text-soft">Loading companies…</p>
              </Command.Loading>
            ) : (
              <Command.Empty className="px-3 py-6 text-center text-[13.5px] text-soft">
                No saved company matches.
              </Command.Empty>
            )}
            {value !== null && (
              <Command.Item
                value="__clear__ unlink"
                onSelect={() => {
                  onClear();
                  setOpen(false);
                }}
                className={itemClass}
              >
                <X /> <span className="text-soft">Don't link a saved company</span>
              </Command.Item>
            )}
            {items.map((c) => (
              <Command.Item
                key={c.id}
                value={`${c.name} ${c.city ?? ""} #${c.id}`}
                onSelect={() => {
                  onSelect(c);
                  setOpen(false);
                }}
                className={itemClass}
              >
                <Check className={cn(c.id === value ? "opacity-100" : "opacity-0")} />
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                {(c.city || c.state) && (
                  <span className="truncate text-[12.5px] text-faint">{c.city || c.state}</span>
                )}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
