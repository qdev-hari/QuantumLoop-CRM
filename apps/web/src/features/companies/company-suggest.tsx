import { useQuery } from "@tanstack/react-query";
import { Building2, Check, Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { AnimatePresence, motion, quick, useReducedMotion } from "@/components/motion";
import { Input } from "@/components/ui/field";
import { useDebounced } from "@/features/leads/lib";
import { cn } from "@/lib/utils";
import { type CompanyMatch, suggestQuery } from "./queries";

/**
 * Company name input with existing-company suggestions (SPEC 5.2/5.3): after 250 ms and 2+ characters
 * it lists up to 8 matches. Picking one sets the id; typing again clears it.
 */
export function CompanyCombobox({
  value,
  companyId,
  onType,
  onPick,
  inputProps,
  placeholder = "Start typing to find or create…",
}: {
  value: string;
  companyId: number | null;
  onType: (name: string) => void;
  onPick: (m: CompanyMatch) => void;
  inputProps?: { id: string; "aria-invalid"?: boolean; "aria-describedby"?: string };
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const reduce = useReducedMotion();
  const term = useDebounced(value.trim(), 250);
  const enabled = !companyId && term.length >= 2;
  const { data, isFetching } = useQuery({ ...suggestQuery(term), enabled });
  const matches = enabled ? (data?.matches ?? []) : [];
  const show = open && matches.length > 0;

  const pick = (m: CompanyMatch) => {
    onPick(m);
    setOpen(false);
  };

  return (
    <div className="relative">
      <div className="relative">
        <Input
          {...inputProps}
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          role="combobox"
          aria-expanded={show}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={show ? `${listId}-${active}` : undefined}
          className="pr-9"
          onChange={(e) => {
            onType(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (!show) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => (a + 1) % matches.length);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (a - 1 + matches.length) % matches.length);
            } else if (e.key === "Enter") {
              e.preventDefault();
              const m = matches[active];
              if (m) pick(m);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-soft">
          {companyId ? (
            <Check className="size-4 text-success" aria-label="Existing company selected" />
          ) : isFetching && enabled ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : null}
        </span>
      </div>
      <AnimatePresence>
        {show && (
          <motion.div
            initial={{ opacity: 0, y: reduce ? 0 : -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={quick}
            className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-line bg-raised shadow-pop"
          >
            <p className="border-b border-line px-3 py-2 text-[12px] font-semibold text-faint">
              Possible existing matches — use one, or keep typing to create new
            </p>
            <div
              id={listId}
              role="listbox"
              aria-label="Existing companies"
              className="max-h-64 overflow-y-auto p-1"
            >
              {matches.map((m, i) => (
                <div
                  key={m.id}
                  id={`${listId}-${i}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(m);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={cn(
                    "flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[14px]",
                    i === active && "bg-panel-tint",
                  )}
                >
                  <Building2 className="size-4 shrink-0 text-soft" aria-hidden />
                  <span className="min-w-0 flex-1 truncate font-semibold">{m.name}</span>
                  {(m.industry || m.city) && (
                    <span className="max-w-[45%] truncate text-[12.5px] text-faint">
                      {[m.industry, m.city].filter(Boolean).join(" · ")}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
