// Small pieces the super admin pages share.
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Copy, ScrollText, Search, X } from "lucide-react";
import { toast } from "sonner";
import { RailMark } from "@/components/layout/nav-icons";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, CompanyInitials, EmptyState, Panel, Skeleton } from "@/components/ui/display";
import { Input } from "@/components/ui/field";
import { cn, formatDateTime } from "@/lib/utils";
import { tenantsQuery } from "./api";

export const copy = (text: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast.success("Copied."),
    () => toast.error("Select it and copy it."),
  );

/** Something shown once and never again, such as a temporary password or a setup link. */
export function ShownOnce({
  title,
  description,
  value,
  lines = [],
  onClose,
}: {
  title: string;
  description: string;
  value: string;
  lines?: string[];
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} description={description}>
        <p className="select-all break-all rounded-control border border-line bg-panel-tint p-3 font-mono text-[15px]">
          {value}
        </p>
        {lines.map((l) => (
          <p key={l} className="text-[13px] text-soft">
            {l}
          </p>
        ))}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Done
          </Button>
          <Button onClick={() => copy(value)}>
            <Copy /> Copy
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A number with what it counts, for the overview and a company's page. */
export function Stat({
  label,
  value,
  note,
  tone,
  href,
}: {
  label: string;
  value: React.ReactNode;
  note?: React.ReactNode;
  tone?: "danger" | "warning";
  href?: string;
}) {
  const body = (
    <>
      <p className="text-[12.5px] font-semibold text-soft">{label}</p>
      <p
        className={cn(
          "tabular mt-1 text-[26px] font-bold leading-tight tracking-[-0.01em]",
          tone === "danger" && "text-danger",
          tone === "warning" && "text-warning",
        )}
      >
        {value}
      </p>
      {note && <p className="mt-0.5 text-[12.5px] text-soft">{note}</p>}
    </>
  );
  return (
    <Panel className={cn("relative min-w-0 p-4", href && "transition-colors hover:bg-panel-tint")}>
      {body}
      {href && (
        <a href={href} className="absolute inset-0 rounded-panel">
          <span className="sr-only">Open {label}</span>
        </a>
      )}
    </Panel>
  );
}

const LABELS: Record<string, string> = {
  name: "name",
  modules: "modules",
  maxUsers: "user limit",
  emailDomain: "email domain",
  notes: "notes",
  slug: "address",
  domain: "own domain",
};
/** One line about what an activity entry changed. */
export function detail(d: Record<string, unknown>) {
  if (d.after && typeof d.after === "object")
    return `Changed: ${Object.keys(d.after)
      .map((k) => LABELS[k] ?? k)
      .join(", ")}`;
  if (typeof d.reason === "string") return d.reason;
  if (typeof d.for === "string") return d.for;
  if (typeof d.title === "string") return d.title;
  if (typeof d.subject === "string") return d.subject;
  if (typeof d.plan === "string") return d.plan;
  if (typeof d.amount === "number") return `₹${d.amount.toLocaleString("en-IN")}`;
  return "";
}

export const when = formatDateTime;

/** The line of small headings over a list, on wide screens. */
export const HEADS = "hidden border-b border-line px-4 py-2.5 text-[12px] font-semibold text-faint";
export const BACK = "inline-flex items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink";

export function SearchBox({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <div className="relative min-w-0 flex-1 basis-56 md:max-w-md">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
        aria-hidden
      />
      <Input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="pl-9 pr-9"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute right-1 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-control text-soft hover:bg-panel-tint hover:text-ink"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

export function LoadingRows({ rows = 5 }: { rows?: number }) {
  return (
    <ul aria-label="Loading" className="divide-y divide-line">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3.5">
          <Skeleton className="size-9 rounded-lg" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/5" />
          </div>
          <Skeleton className="h-6 w-20 rounded-full" />
        </li>
      ))}
    </ul>
  );
}

export type ActivityEntry = {
  id: number;
  adminId: number | null;
  adminName: string;
  action: string;
  tenantId: number | null;
  tenantName: string | null;
  details: Record<string, unknown>;
  createdAt: string;
};
const ACTIVITY_GRID =
  "lg:grid lg:grid-cols-[10.5rem_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.1fr)_minmax(0,1.6fr)] lg:items-center lg:gap-4";

/** What super admins did, drawn like a company's own activity log. */
export function ActivityRows({ entries, empty }: { entries: ActivityEntry[]; empty: string }) {
  if (!entries.length) return <EmptyState icon={<ScrollText />} title={empty} />;
  return (
    <>
      <div className={cn(HEADS, ACTIVITY_GRID)} aria-hidden>
        <span>Time</span>
        <span>Super admin</span>
        <span>Action</span>
        <span>Company</span>
        <span>Details</span>
      </div>
      <AnimatedList className="divide-y divide-line">
        {entries.map((e) => {
          const company =
            e.tenantName && e.tenantId ? (
              <a href={`#company/${e.tenantId}`} className="hover:text-link">
                {e.tenantName}
              </a>
            ) : (
              e.tenantName
            );
          return (
            <ListItem key={e.id} className="px-4 py-3 text-[13.5px] lg:py-2.5">
              <div className={cn("hidden", ACTIVITY_GRID)}>
                <time dateTime={e.createdAt} className="tabular text-soft">
                  {when(e.createdAt)}
                </time>
                <span className="flex min-w-0 items-center gap-2">
                  <Avatar name={e.adminName} id={e.adminId} size="xs" />
                  <span className="truncate">{e.adminName}</span>
                </span>
                <span className="min-w-0">
                  <Badge tone="accent">{e.action}</Badge>
                </span>
                <span className="min-w-0 truncate text-soft">{company || "—"}</span>
                <span className="min-w-0 break-words text-soft">{detail(e.details) || "—"}</span>
              </div>
              <div className="flex min-w-0 gap-3 lg:hidden">
                <Avatar name={e.adminName} id={e.adminId} size="sm" className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="min-w-0 break-words">
                    <strong className="font-semibold">{e.adminName}</strong>{" "}
                    <span className="text-soft">·</span>{" "}
                    <span className="font-semibold text-accent">{e.action}</span>
                  </p>
                  {company && <p className="min-w-0 truncate text-[13px] text-soft">{company}</p>}
                  {detail(e.details) && (
                    <p className="min-w-0 break-words text-[13px] text-soft">{detail(e.details)}</p>
                  )}
                  <time dateTime={e.createdAt} className="tabular text-[12px] text-faint">
                    {when(e.createdAt)}
                  </time>
                </div>
              </div>
            </ListItem>
          );
        })}
      </AnimatedList>
    </>
  );
}

/** The link at the right of a panel's heading, as on the dashboard. */
export const More = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a
    href={href}
    className="inline-flex items-center gap-1 text-[13px] font-semibold text-soft hover:text-ink"
  >
    {children} <ArrowUpRight className="size-4" aria-hidden />
  </a>
);

/** A company as it shows itself: its icon, else its logo, else its initials. */
export function CompanyPicture({ id, name, large }: { id: number; name: string; large?: boolean }) {
  const company = useQuery(tenantsQuery).data?.tenants.find((t) => t.id === id);
  if (!company?.pictureUrl && !company?.isPrimary) return <CompanyInitials name={name} large={large} />;
  return (
    <span
      className={cn(
        // White in dark mode too: most logos are drawn for paper.
        "grid shrink-0 place-items-center overflow-hidden rounded-lg border border-line bg-white p-1",
        large ? "size-12" : "size-9",
      )}
      data-ink="dark"
      aria-hidden
    >
      {company.pictureUrl ? (
        <img src={company.pictureUrl} alt="" className="size-full object-contain" />
      ) : (
        <RailMark className="w-full" />
      )}
    </span>
  );
}
