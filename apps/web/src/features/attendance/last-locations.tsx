// Where each person last fetched their location. Nothing is tracked, so every place is shown with its time
// and an old one is marked as old.
import { useQuery } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { Avatar, Badge, Panel, PanelHeader, Skeleton, type Tone } from "@/components/ui/display";
import { api, call, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";

const locationsQuery = {
  queryKey: ["attendance", "locations"],
  queryFn: () => call(api.locations.$get()),
  staleTime: 30_000,
};

const DUTY: Record<"on" | "out" | "not_in", [label: string, tone: Tone]> = {
  on: ["On duty", "success"],
  out: ["Checked out", "neutral"],
  not_in: ["Not in", "neutral"],
};

function ago(iso: string) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export function LastLocations() {
  const { data, error } = useQuery(locationsQuery);
  return (
    <Panel>
      <PanelHeader
        title="Last locations"
        description="The last place each person fetched it, at a punch or a visit. This is not live."
      />
      {error ? (
        <p className="px-4 py-6 text-center text-[13.5px] text-danger">{errorMessage(error)}</p>
      ) : !data ? (
        <Skeleton className="m-4 h-24" />
      ) : !data.people.length ? (
        <p className="px-4 py-6 text-center text-[13.5px] text-faint">Nobody to show yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {data.people.map((p) => (
            <li key={p.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
              <Avatar name={p.name} id={p.id} size="sm" />
              <div className="min-w-0 flex-1 basis-44">
                <p className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[14px] font-semibold">{p.name}</span>
                  {p.duty && <Badge tone={DUTY[p.duty][1]}>{DUTY[p.duty][0]}</Badge>}
                </p>
                <p className="truncate text-[12.5px] text-soft">
                  {p.last ? `${p.last.what} · ${formatDateTime(p.last.at)}` : "No location yet"}
                  {p.branch && ` · ${p.branch}`}
                </p>
              </div>
              {p.last && (
                <div className="flex items-center gap-2 text-[12.5px]">
                  <span className={p.last.today ? "text-soft" : "font-semibold text-warning"}>
                    {ago(p.last.at)}
                    {!p.last.today && ", old"}
                  </span>
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${p.last.lat},${p.last.lng}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Where ${p.name} was, on a map`}
                    className="inline-flex items-center gap-1 text-link hover:underline"
                  >
                    <MapPin className="size-3.5" aria-hidden />
                    {p.last.accuracy === null ? "Map" : `Map, to within ${Math.round(p.last.accuracy)} m`}
                  </a>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
