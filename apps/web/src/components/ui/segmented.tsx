import { motion } from "motion/react";
import { useId } from "react";
import { spring } from "@/components/motion";
import { cn } from "@/lib/utils";

/** Segmented control with a sliding indicator (view switches, filters, tabs). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  size = "md",
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: ReadonlyArray<{ value: T; label: React.ReactNode; count?: number }>;
  className?: string;
  size?: "sm" | "md";
  label: string;
}) {
  const id = useId();
  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn(
        "inline-flex max-w-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg border border-line bg-panel-tint p-0.5",
        className,
      )}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative isolate flex shrink-0 items-center gap-1.5 rounded-md font-semibold transition-colors duration-150",
              size === "sm" ? "h-7 px-2.5 text-[12.5px]" : "h-8 px-3 text-[13px]",
              active ? "text-ink" : "text-soft hover:text-ink",
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                transition={spring}
                className="absolute inset-0 -z-10 rounded-md bg-panel shadow-[0_1px_2px_rgb(0_0_0/0.08)] ring-1 ring-line"
              />
            )}
            {o.label}
            {o.count !== undefined && (
              <span className={cn("tabular text-[11.5px]", active ? "text-soft" : "text-faint")}>
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
