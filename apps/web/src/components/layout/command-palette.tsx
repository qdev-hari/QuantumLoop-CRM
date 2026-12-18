import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Command } from "cmdk";
import { Building2, FileText, Landmark, Loader2, Search, User, UserRound } from "lucide-react";
import { Dialog as D } from "radix-ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { call, send } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useLeadNames, useMenuNames, useNames } from "@/lib/setup";
import { navFor } from "./nav";
import { NavIcon } from "./nav-icons";

let open = false;
const subs = new Set<() => void>();
function setOpen(v: boolean) {
  open = v;
  for (const s of subs) s();
}
export const openCommandPalette = () => setOpen(true);

type Results = {
  cases: Array<{ id: number; number: string; borrowerName: string }>;
  companies: Array<{ id: number; name: string; city: string | null; industry: string | null }>;
  contacts: Array<{
    id: number;
    name: string;
    companyId: number;
    companyName: string | null;
    phone: string | null;
  }>;
  leads: Array<{ id: number; name: string; companyName: string | null; stage: string; phone: string }>;
  invoices: Array<{ id: number; invoiceNo: string; billName: string }>;
};

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

const itemClass =
  "flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2.5 text-[14px] outline-none data-[selected=true]:bg-panel-tint [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-soft";

/** Ctrl/Cmd+K global search (PLAN 8.1). Results honour the same visibility rules as /search. */
export function CommandPalette() {
  const isOpen = useSyncExternalStore(
    (l) => {
      subs.add(l);
      return () => subs.delete(l);
    },
    () => open,
  );
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim(), 180);
  const me = useMe();
  const navigate = useNavigate();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const names = useLeadNames();
  const caseNames = useNames("case");
  const companyNames = useNames("company");
  const { data, isFetching } = useQuery({
    queryKey: ["search", term],
    queryFn: () => call(send(`/api/search?q=${encodeURIComponent(term)}`)) as Promise<Results>,
    enabled: isOpen && term.length >= 2,
    staleTime: 15_000,
  });

  const go = (to: string) => {
    setOpen(false);
    setQ("");
    navigate({ to, viewTransition: true });
  };
  const pages = navFor(me, useMenuNames()).flatMap((s) => s.items);

  return (
    <D.Root open={isOpen} onOpenChange={setOpen}>
      <D.Portal>
        <D.Overlay className="dialog-overlay fixed inset-0 z-50 bg-[var(--scrim)]" />
        <D.Content
          className="pop-content fixed inset-x-3 top-[10dvh] z-50 mx-auto max-w-xl overflow-hidden rounded-xl border border-line bg-raised shadow-pop outline-none"
          aria-describedby={undefined}
        >
          <D.Title className="sr-only">Search</D.Title>
          <Command shouldFilter={false} loop className="flex max-h-[70dvh] flex-col">
            <div className="flex items-center gap-2 border-b border-line px-3.5">
              {isFetching ? (
                <Loader2 className="size-4 animate-spin text-soft" />
              ) : (
                <Search className="size-4 text-soft" />
              )}
              <Command.Input
                value={q}
                onValueChange={setQ}
                placeholder="Search by name, phone or number…"
                className="h-12 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
              />
            </div>
            <Command.List className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {term.length >= 2 && data && (
                <>
                  <Command.Empty className="px-3 py-8 text-center text-[13.5px] text-soft">
                    No matches for "{term}".
                  </Command.Empty>
                  {data.cases.length > 0 && (
                    <Command.Group
                      heading={caseNames.Many}
                      className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:text-faint"
                    >
                      {data.cases.map((l) => (
                        <Command.Item
                          key={`k${l.id}`}
                          value={`case-${l.id}`}
                          onSelect={() => go(`/cases/${l.id}`)}
                          className={itemClass}
                        >
                          <Landmark />
                          <span className="min-w-0 flex-1 truncate">{l.borrowerName}</span>
                          <span className="truncate text-[12.5px] text-faint">{l.number}</span>
                        </Command.Item>
                      ))}
                    </Command.Group>
                  )}
                  {data.leads.length > 0 && (
                    <Command.Group
                      heading={names.Many}
                      className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:text-faint"
                    >
                      {data.leads.map((l) => (
                        <Command.Item
                          key={`l${l.id}`}
                          value={`lead-${l.id}`}
                          onSelect={() => go(`/leads/${l.id}`)}
                          className={itemClass}
                        >
                          <UserRound />
                          <span className="min-w-0 flex-1 truncate">{l.name}</span>
                          <span className="truncate text-[12.5px] text-faint">
                            {l.companyName ?? l.phone}
                          </span>
                        </Command.Item>
                      ))}
                    </Command.Group>
                  )}
                  {data.companies.length > 0 && (
                    <Command.Group
                      heading={companyNames.Many}
                      className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:text-faint"
                    >
                      {data.companies.map((c) => (
                        <Command.Item
                          key={`c${c.id}`}
                          value={`company-${c.id}`}
                          onSelect={() => go(`/contacts/companies/${c.id}`)}
                          className={itemClass}
                        >
                          <Building2 />
                          <span className="min-w-0 flex-1 truncate">{c.name}</span>
                          <span className="truncate text-[12.5px] text-faint">{c.city ?? c.industry}</span>
                        </Command.Item>
                      ))}
                    </Command.Group>
                  )}
                  {data.contacts.length > 0 && (
                    <Command.Group
                      heading="Contacts"
                      className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:text-faint"
                    >
                      {data.contacts.map((c) => (
                        <Command.Item
                          key={`p${c.id}`}
                          value={`contact-${c.id}`}
                          onSelect={() => go(`/contacts/companies/${c.companyId}`)}
                          className={itemClass}
                        >
                          <User />
                          <span className="min-w-0 flex-1 truncate">{c.name}</span>
                          <span className="truncate text-[12.5px] text-faint">{c.companyName}</span>
                        </Command.Item>
                      ))}
                    </Command.Group>
                  )}
                  {data.invoices.length > 0 && (
                    <Command.Group
                      heading="Invoices"
                      className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:text-faint"
                    >
                      {data.invoices.map((i) => (
                        <Command.Item
                          key={`i${i.id}`}
                          value={`invoice-${i.id}`}
                          onSelect={() => go(`/invoices/${i.id}`)}
                          className={itemClass}
                        >
                          <FileText />
                          <span className="min-w-0 flex-1 truncate">{i.invoiceNo}</span>
                          <span className="truncate text-[12.5px] text-faint">{i.billName}</span>
                        </Command.Item>
                      ))}
                    </Command.Group>
                  )}
                  <Command.Item
                    value="see-all"
                    onSelect={() => go(`/search?q=${encodeURIComponent(term)}`)}
                    className={itemClass}
                  >
                    <Search />
                    See all results for "{term}"
                  </Command.Item>
                </>
              )}
              {term.length < 2 && (
                <Command.Group
                  heading="Go to"
                  className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-bold [&_[cmdk-group-heading]]:text-faint"
                >
                  {pages.map((p) => (
                    <Command.Item key={p.to} value={p.to} onSelect={() => go(p.to)} className={itemClass}>
                      <NavIcon name={p.glyph} />
                      {p.label}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
