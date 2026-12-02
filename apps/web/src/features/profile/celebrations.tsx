import { addDays } from "@crm/shared/time";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Award, Cake } from "lucide-react";
import { Avatar, Badge, Panel, PanelHeader } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { formatDay } from "@/lib/utils";

const fetchCelebrations = () => call(api.profiles.celebrations.$get());
const celebrationsQuery = queryOptions({
  queryKey: ["celebrations"],
  queryFn: fetchCelebrations,
  staleTime: 30 * 60_000,
});

/** Birthdays and work anniversaries in the next two weeks. Hidden when there are none. */
export function Celebrations() {
  const { data } = useQuery(celebrationsQuery);
  if (!data?.items.length) return null;
  const when = (date: string) =>
    date === data.today
      ? "Today"
      : date === addDays(data.today, 1)
        ? "Tomorrow"
        : formatDay(date, { year: undefined });
  return (
    <Panel>
      <PanelHeader
        title="Celebrations"
        description="Birthdays and work anniversaries in the next two weeks"
      />
      <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))] 2xl:grid-cols-[repeat(3,minmax(0,1fr))]">
        {data.items.map((item) => (
          <li key={`${item.kind}${item.userId}`} className="min-w-0 border-b border-line">
            <Link
              to="/profile/$id"
              params={{ id: String(item.userId) }}
              className="flex min-h-14 min-w-0 items-center gap-3 px-4 py-2 transition-colors hover:bg-panel-tint"
            >
              <Avatar name={item.name} id={item.userId} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold">{item.name}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-soft">
                  {item.kind === "birthday" ? (
                    <Cake className="size-3.5 shrink-0" aria-hidden />
                  ) : (
                    <Award className="size-3.5 shrink-0" aria-hidden />
                  )}
                  <span className="truncate">
                    {item.kind === "birthday"
                      ? "Birthday"
                      : `${item.years} ${item.years === 1 ? "year" : "years"} with the company`}
                  </span>
                </span>
              </span>
              <Badge tone={item.date === data.today ? "success" : "neutral"}>{when(item.date)}</Badge>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
