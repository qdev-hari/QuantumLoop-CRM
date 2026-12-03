import { useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Building2, Check, ChevronsUpDown, Home, Loader2, Plus, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/menu";
import { api, call, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { projectFormOptionsQuery } from "./queries";

const itemClass =
  "flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-[14px] data-[selected=true]:bg-panel-tint [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-soft";

type Company = { id: number; name: string };

/**
 * The project's client: type to find a company, add a new one by name, or leave the project
 * internal. Replaces a plain dropdown that was too long to scan.
 */
export function ClientPicker({
  id,
  value,
  companies,
  disabled,
  onChange,
}: {
  id?: string;
  value: number | null;
  companies: Company[];
  disabled?: boolean;
  onChange: (companyId: number | null) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [adding, setAdding] = useState(false);
  // A company added here shows by name at once, before the options list reloads.
  const [added, setAdded] = useState<Company[]>([]);
  const all = [...companies, ...added.filter((a) => !companies.some((c) => c.id === a.id))];
  const current = all.find((c) => c.id === value);
  const typed = term.replace(/\s+/g, " ").trim();
  const needle = typed.toLowerCase();
  const exists = all.some((c) => c.name.trim().toLowerCase() === needle);
  // Filtered here, not by the list component, so the order is fixed: matching companies first,
  // then "internal", and "add new" last. Enter on a half-typed name then picks an existing
  // company instead of creating one by accident.
  const matches = needle ? all.filter((c) => c.name.toLowerCase().includes(needle)) : all;
  const showInternal = !needle || "internal project (no client)".includes(needle);

  const close = () => {
    setOpen(false);
    setTerm("");
  };
  const addCompany = async () => {
    if (!typed || adding) return;
    setAdding(true);
    try {
      const made = await call(api.companies.$post({ json: { name: typed } as never }));
      setAdded((list) => [...list, { id: made.id, name: typed }]);
      onChange(made.id);
      toast.success(made.message);
      qc.invalidateQueries({ queryKey: projectFormOptionsQuery.queryKey });
      qc.invalidateQueries({ queryKey: ["companies"] });
      close();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };

  // With nothing typed "internal" leads the list; while searching it follows the matches.
  const internal = (
    <Command.Item
      value="internal project no client"
      onSelect={() => {
        onChange(null);
        close();
      }}
      className={itemClass}
    >
      <Check className={cn(value === null ? "opacity-100" : "opacity-0")} />
      <span className="text-soft">Internal project (no client)</span>
    </Command.Item>
  );

  return (
    <Popover open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="flex h-10 w-full min-w-0 items-center gap-2 rounded-control border border-line-strong bg-panel px-3 text-left text-[14px] transition-[border-color,box-shadow] duration-150 hover:border-soft focus:border-focus focus:outline-none focus:ring-3 focus:ring-focus/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {current ? (
            <Building2 className="size-4 shrink-0 text-soft" aria-hidden />
          ) : (
            <Home className="size-4 shrink-0 text-soft" aria-hidden />
          )}
          <span className={cn("min-w-0 flex-1 truncate", !current && "text-soft")}>
            {current ? current.name : "Internal project (no client)"}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-soft" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(28rem,calc(100vw-1.5rem))] p-0" align="start">
        <Command loop shouldFilter={false} className="flex max-h-[min(24rem,60dvh)] flex-col">
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="size-4 shrink-0 text-faint" aria-hidden />
            <Command.Input
              autoFocus
              value={term}
              onValueChange={setTerm}
              placeholder="Type a company name…"
              aria-label="Find or add a client company"
              className="h-11 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
            />
          </div>
          <Command.List className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {!needle && internal}
            {matches.map((c) => (
              <Command.Item
                key={c.id}
                value={`${c.name} #${c.id}`}
                onSelect={() => {
                  onChange(c.id);
                  close();
                }}
                className={itemClass}
              >
                <Check className={cn(c.id === value ? "opacity-100" : "opacity-0")} />
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
              </Command.Item>
            ))}
            {needle && showInternal && internal}
            {typed && !exists && (
              <Command.Item
                value={`${typed} __add__`}
                onSelect={addCompany}
                disabled={adding}
                className={itemClass}
              >
                {adding ? <Loader2 className="animate-spin" /> : <Plus />}
                <span className="min-w-0 flex-1 truncate">
                  Add <strong>“{typed}”</strong> as a new company
                </span>
              </Command.Item>
            )}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
