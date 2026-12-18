import type { RecordType } from "@crm/shared/records";
import { initials } from "@crm/shared/time";
import { avatarUrl, usePerson } from "@/lib/people";
import { useStage } from "@/lib/setup";
import { cn, tagTone, toneOf } from "@/lib/utils";

export function Panel({
  className,
  as: Tag = "section",
  ...props
}: React.HTMLAttributes<HTMLElement> & { as?: "section" | "div" | "article" | "aside" | "li" }) {
  return (
    <Tag
      className={cn("min-w-0 rounded-panel border border-line bg-panel shadow-card", className)}
      {...props}
    />
  );
}

export function PanelHeader({
  title,
  actions,
  description,
  className,
}: {
  title: React.ReactNode;
  actions?: React.ReactNode;
  description?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[15px] font-semibold">{title}</h2>
        {description && <p className="text-[12.5px] text-soft">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const TONES = {
  neutral: "bg-panel-tint text-soft border-line",
  accent: "bg-accent-soft text-accent border-transparent",
  success: "bg-success-soft text-success border-transparent",
  warning: "bg-warning-soft text-warning border-transparent",
  danger: "bg-danger-soft text-danger border-transparent",
  violet:
    "bg-[color-mix(in_srgb,#7a5ce0_13%,transparent)] text-[#6a4fd0] dark:text-[#a993ff] border-transparent",
  orange:
    "bg-[color-mix(in_srgb,#e38a1e_14%,transparent)] text-[#b8650a] dark:text-[#ffb15e] border-transparent",
  blue: "bg-[color-mix(in_srgb,#2b6cb0_12%,transparent)] text-[#2b6cb0] dark:text-[#8cbcff] border-transparent",
} as const;
export type Tone = keyof typeof TONES;

export function Badge({
  tone = "neutral",
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 max-w-full items-center gap-1 truncate whitespace-nowrap rounded-full border px-2.5 text-[12px] font-semibold transition-colors duration-200",
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}

export function StageBadge({
  stage,
  type,
  className,
}: {
  stage: string;
  type?: RecordType;
  className?: string;
}) {
  const def = useStage(stage, type);
  return (
    <Badge
      tone={def?.tone ?? "neutral"}
      className={cn(def?.kind === "lost" && "line-through decoration-1", className)}
    >
      {def?.label ?? stage}
    </Badge>
  );
}

export const INTEREST_TONES: Record<string, Tone> = { Hot: "danger", Warm: "orange", Cold: "blue" };

const AVATAR_TONES = [
  "bg-[#e0e8ff] text-[#2f4aa8] dark:bg-[#24335c] dark:text-[#a9c0ff]",
  "bg-[#ffe4dc] text-[#b5401a] dark:bg-[#4a2a22] dark:text-[#ffb59b]",
  "bg-[#dff5e8] text-[#1f7a4a] dark:bg-[#1f3d2d] dark:text-[#8be0b2]",
  "bg-[#f3e2ff] text-[#7a32b0] dark:bg-[#3a2550] dark:text-[#d6a8ff]",
  "bg-[#fff1cc] text-[#8a5a00] dark:bg-[#44381a] dark:text-[#ffd77a]",
];

/**
 * A person's picture, or their initials. The photo comes from the employee directory, matched on
 * id and name, so an Avatar drawn for a lead or a company (which reuse this for initials) never
 * shows somebody's face.
 */
export function Avatar({
  name,
  id,
  size = "md",
  presence,
  className,
}: {
  name: string | null | undefined;
  id?: number | null;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  /** Show a green dot while this employee is online. */
  presence?: boolean;
  className?: string;
}) {
  const sizes = {
    xs: "size-6 text-[10px]",
    sm: "size-7 text-[11px]",
    md: "size-9 text-[12.5px]",
    lg: "size-12 text-[15px]",
    xl: "size-24 text-[28px] sm:size-28",
  };
  const found = usePerson(id);
  const person = found && found.name === name ? found : undefined;
  return (
    <span
      className={cn(
        "relative inline-grid shrink-0 select-none place-items-center rounded-full font-bold",
        AVATAR_TONES[toneOf(id ?? 0)],
        sizes[size],
        className,
      )}
      title={name ?? undefined}
      aria-hidden
    >
      {person?.avatar ? (
        <img
          src={avatarUrl(person.id, person.avatar)}
          alt=""
          loading="lazy"
          className="size-full rounded-full object-cover"
        />
      ) : (
        initials(name)
      )}
      {presence && person?.online && (
        <span
          className={cn(
            "absolute bottom-0 right-0 rounded-full bg-success ring-2 ring-panel",
            size === "xl" ? "size-4" : size === "lg" ? "size-3" : "size-2.5",
          )}
        />
      )}
    </span>
  );
}

const TAG_TONES = [
  "bg-[#e7efff] text-[#2f4aa8] dark:bg-[#22304f] dark:text-[#a9c0ff]",
  "bg-[#e5f6ee] text-[#1f7a4a] dark:bg-[#1e3a2b] dark:text-[#8be0b2]",
  "bg-[#fff0e0] text-[#a8560a] dark:bg-[#43301b] dark:text-[#ffbe7a]",
  "bg-[#f3e6ff] text-[#7a32b0] dark:bg-[#36244b] dark:text-[#d6a8ff]",
  "bg-[#ffe6ea] text-[#b3263d] dark:bg-[#47222a] dark:text-[#ff9fb0]",
  "bg-[#e3f5f7] text-[#16707a] dark:bg-[#1b3a3e] dark:text-[#86dbe3]",
];

export function Tag({ tag, className }: { tag: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5.5 items-center rounded px-1.5 text-[11.5px] font-semibold",
        TAG_TONES[tagTone(tag)],
        className,
      )}
    >
      {tag}
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton h-4", className)} aria-hidden />;
}

export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-2 px-6 py-12 text-center", className)}>
      {icon && (
        <div className="mb-1 grid size-12 place-items-center rounded-full bg-panel-tint text-soft [&_svg]:size-6">
          {icon}
        </div>
      )}
      <p className="text-[15px] font-bold">{title}</p>
      {children && <div className="max-w-md text-[13.5px] text-soft">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Key/value list used on detail pages. */
export function Facts({
  items,
  className,
}: {
  items: ReadonlyArray<readonly [React.ReactNode, React.ReactNode]>;
  className?: string;
}) {
  return (
    <dl
      className={cn(
        "grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 sm:grid-cols-[repeat(2,minmax(0,1fr))]",
        className,
      )}
    >
      {items.map(([k, val], i) => (
        <div key={i} className="min-w-0">
          <dt className="text-[12px] font-semibold text-faint">{k}</dt>
          <dd className="mt-0.5 break-words text-[14px]">
            {val === "" || val === null || val === undefined ? <span className="text-faint">—</span> : val}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A company's two letters in a tile, where a person would have a picture. */
export function CompanyInitials({ name, large }: { name: string; large?: boolean }) {
  const words = name.split(/\s+/).filter(Boolean);
  const text = ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase() || "?";
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-lg bg-accent-soft font-bold text-accent",
        large ? "size-12 text-[15px]" : "size-9 text-[12.5px]",
      )}
      aria-hidden
    >
      {text}
    </span>
  );
}
