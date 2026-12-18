// Small pieces the super admin pages share.
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Panel } from "@/components/ui/display";
import { cn } from "@/lib/utils";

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
          "tabular mt-1 text-[24px] font-bold leading-tight",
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
    <Panel className="min-w-0 p-4">
      {href ? (
        <a href={href} className="block no-underline hover:opacity-80">
          {body}
        </a>
      ) : (
        body
      )}
    </Panel>
  );
}

export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });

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
