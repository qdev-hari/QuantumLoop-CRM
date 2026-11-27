import { motion } from "motion/react";
import { quick, useReducedMotion } from "@/components/motion";
import { Badge, type Tone } from "@/components/ui/display";
import { cn } from "@/lib/utils";

export const PROJECT_STATUS_TONES: Record<string, Tone> = {
  Planning: "violet",
  "In Progress": "blue",
  "On Hold": "neutral",
  "Client Review": "orange",
  Completed: "success",
  Cancelled: "danger",
};

export function ProjectStatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <Badge tone={PROJECT_STATUS_TONES[status] ?? "neutral"} className={className}>
      {status}
    </Badge>
  );
}

const PRIORITY_TONES: Record<string, Tone> = { High: "danger", Medium: "warning", Low: "neutral" };

export function PriorityBadge({ priority }: { priority: string }) {
  return <Badge tone={PRIORITY_TONES[priority] ?? "neutral"}>{priority}</Badge>;
}

/** Task status colours, as on the task board and in the PDF report. */
export const TASK_STATUS_BAR: Record<string, string> = {
  "To Do": "bg-line-strong",
  Planning: "bg-[#7a5ce0]",
  "In Progress": "bg-accent",
  "At Risk": "bg-danger",
  "Update Required": "bg-warning",
  "On Hold": "bg-faint",
  Complete: "bg-success",
};

/** A horizontal bar that grows from the left (scaleX, so only transform animates). */
export function Bar({
  fraction,
  className,
  barClassName = "bg-success",
  label,
}: {
  fraction: number;
  className?: string;
  barClassName?: string;
  label?: string;
}) {
  const reduce = useReducedMotion();
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  return (
    <span
      className={cn("block h-2 overflow-hidden rounded-full bg-panel-tint", className)}
      {...(label
        ? {
            role: "progressbar",
            "aria-label": label,
            "aria-valuemin": 0,
            "aria-valuemax": 100,
            "aria-valuenow": Math.round(f * 100),
          }
        : { "aria-hidden": true })}
    >
      <motion.span
        className={cn("block h-full w-full origin-left rounded-full", barClassName)}
        initial={reduce ? false : { scaleX: 0 }}
        animate={{ scaleX: f }}
        transition={{ ...quick, duration: 0.6 }}
      />
    </span>
  );
}

export const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
