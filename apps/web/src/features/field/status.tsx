import { VISIT_STATUS_LABELS, type VisitStatus } from "@crm/shared/enums";
import { Badge, type Tone } from "@/components/ui/display";
import { cn, formatTime } from "@/lib/utils";

export const STATUS_TONES: Record<VisitStatus, Tone> = {
  scheduled: "blue",
  checked_in: "warning",
  review_pending: "violet",
  completed: "success",
  needs_correction: "danger",
};

export function statusLabel(status: string) {
  return (
    VISIT_STATUS_LABELS[status as VisitStatus] ??
    status.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase())
  );
}

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <Badge tone={STATUS_TONES[status as VisitStatus] ?? "neutral"} className={className}>
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
      {statusLabel(status)}
    </Badge>
  );
}

export function originLabel(origin: string) {
  return origin === "manager_assigned" ? "Assigned" : "Independent";
}

/** _session_duration: "Xh Ym" from start to end (or now). */
export function sessionDuration(
  startedAt: string | null | undefined,
  endedAt?: string | null,
  now = Date.now(),
) {
  if (!startedAt) return "—";
  const end = endedAt ? new Date(endedAt).getTime() : now;
  const minutes = Math.max(0, Math.floor((end - new Date(startedAt).getTime()) / 60_000));
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function sessionRange(s: { startedAt: string; endedAt: string | null }) {
  return s.endedAt
    ? `${formatTime(s.startedAt)}–${formatTime(s.endedAt)}`
    : `Started ${formatTime(s.startedAt)}`;
}

/** GPS quality bands (SPEC 8.3): ≤ 25 m good, ≤ 75 m moderate, else low. */
export function locationQuality(accuracy: number | null | undefined): { label: string; tone: Tone } {
  if (accuracy !== null && accuracy !== undefined && accuracy <= 25)
    return { label: "Good", tone: "success" };
  if (accuracy !== null && accuracy !== undefined && accuracy <= 75)
    return { label: "Moderate", tone: "warning" };
  return { label: "Low", tone: "danger" };
}

/** OpenStreetMap embed for a point, ±0.003° around it (as the Flask page). */
export function osmEmbed(lat: number, lng: number) {
  const d = 0.003;
  const params = new URLSearchParams({
    bbox: [lng - d, lat - d, lng + d, lat + d].join(","),
    layer: "mapnik",
    marker: `${lat},${lng}`,
  });
  return `https://www.openstreetmap.org/export/embed.html?${params.toString()}`;
}

export function MapPreview({
  lat,
  lng,
  title,
  className,
}: {
  lat: number;
  lng: number;
  title: string;
  className?: string;
}) {
  return (
    <div className={cn("overflow-hidden rounded-control border border-line bg-panel-tint", className)}>
      <iframe
        title={title}
        src={osmEmbed(lat, lng)}
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
        className="block h-56 w-full border-0 sm:h-64"
      />
    </div>
  );
}

export const mapsSearchUrl = (query: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
