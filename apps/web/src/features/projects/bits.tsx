import { findField, optionLabel, type StageTone } from "@crm/shared/records";
import { motion } from "motion/react";
import { quick, useReducedMotion } from "@/components/motion";
import { Badge, StageBadge, type Tone } from "@/components/ui/display";
import { useSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";

export function ProjectStatusBadge({ status, className }: { status: string; className?: string }) {
  return <StageBadge type="project" stage={status} className={className} />;
}

/** The first option is the most urgent. */
const PRIORITY_TONES: Tone[] = ["danger", "warning"];

export function PriorityBadge({ priority }: { priority: string }) {
  const field = findField(useSetup("project"), "priority");
  if (!priority || !field || field.hidden) return null;
  const at = field.options.findIndex((o) => o.key === priority);
  return <Badge tone={PRIORITY_TONES[at] ?? "neutral"}>{optionLabel(field.options, priority)}</Badge>;
}

/** Task status colours, as on the task board and in the PDF report. */
export const TONE_BAR: Record<StageTone, string> = {
  neutral: "bg-line-strong",
  blue: "bg-accent",
  violet: "bg-[#7a5ce0]",
  orange: "bg-[#c9762b]",
  warning: "bg-warning",
  danger: "bg-danger",
  success: "bg-success",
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
