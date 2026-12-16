import { findField, isClosed, optionLabel } from "@crm/shared/records";
import { dueView } from "@crm/shared/time";
import { CalendarClock } from "lucide-react";
import { Avatar, Badge, INTEREST_TONES } from "@/components/ui/display";
import { useLeadSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";

export function OwnerLabel({
  ownerId,
  ownerName,
  meId,
  className,
}: {
  ownerId: number | null;
  ownerName: string | null;
  meId: number;
  className?: string;
}) {
  if (!ownerId) return <span className={cn("text-faint", className)}>Unassigned</span>;
  const self = ownerId === meId;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <Avatar name={ownerName} id={ownerId} size="xs" />
      <span className="truncate">{self ? "You" : (ownerName ?? "Former user")}</span>
    </span>
  );
}

export function DueLabel({
  date,
  stage,
  className,
}: {
  date: string | null;
  stage: string;
  className?: string;
}) {
  const due = dueView(date, isClosed(useLeadSetup(), stage));
  if (!due) return <span className={cn("text-faint", className)}>—</span>;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 font-semibold",
        due.overdue ? "text-danger" : due.today ? "text-warning" : "text-soft",
        className,
      )}
      title={date ?? undefined}
    >
      <CalendarClock className="size-3.5 shrink-0" aria-hidden />
      {due.label}
      {due.overdue && <span className="sr-only"> (overdue)</span>}
    </span>
  );
}

export function HandoffChip({
  managerId,
  managerName,
  meId,
}: {
  managerId: number | null;
  managerName: string | null;
  meId: number;
}) {
  if (!managerId) return null;
  return (
    <Badge
      tone="accent"
      title={`Follow-up handed to ${managerName ?? "a manager"}`}
      className="h-5 px-2 text-[11px]"
    >
      {managerId === meId ? "For you" : `For ${managerName ?? "manager"}`}
    </Badge>
  );
}

export function InterestBadge({
  level,
  className,
}: {
  level: string | null | undefined;
  className?: string;
}) {
  const config = useLeadSetup();
  if (!level) return <span className={cn("text-faint", className)}>—</span>;
  return (
    <Badge tone={INTEREST_TONES[level] ?? "neutral"} className={className}>
      {optionLabel(findField(config, "interestLevel")?.options ?? [], level)}
    </Badge>
  );
}
