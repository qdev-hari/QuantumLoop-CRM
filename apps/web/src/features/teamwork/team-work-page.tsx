import { todayIst } from "@crm/shared/time";
import { useNavigate } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/app-shell";
import { Segmented } from "@/components/ui/segmented";
import { oversees, useMe } from "@/lib/auth";
import { NowBoard } from "./board";
import { DayView } from "./day";
import { DigestView, ProjectHoursView } from "./manager";

export type TeamWorkTab = "now" | "day" | "digest" | "projects";
export type TeamWorkSearch = { tab?: TeamWorkTab; user?: number; date?: string };

export function TeamWorkPage({ search }: { search: TeamWorkSearch }) {
  const me = useMe();
  const navigate = useNavigate();
  const manager = oversees(me, "team_work");
  const tab = search.tab ?? "now";
  const date = search.date ?? todayIst();
  const go = (next: TeamWorkSearch) => navigate({ to: "/team-work", search: next, replace: true });
  return (
    <div className="grid gap-4">
      <PageHeader title="Team Work" subtitle="Who is working on what, and what got done today" />
      <Segmented
        label="Team Work views"
        value={tab}
        onChange={(t) => go({ tab: t })}
        options={[
          { value: "now", label: "Now" },
          { value: "day", label: search.user && search.user !== me.id ? "Their day" : "My day" },
          ...(manager
            ? ([
                { value: "digest", label: "Daily digest" },
                { value: "projects", label: "Project hours" },
              ] as const)
            : []),
        ]}
      />
      {tab === "now" && <NowBoard />}
      {tab === "day" && (
        <DayView
          date={date}
          userId={search.user && search.user !== me.id ? search.user : undefined}
          onDate={(d) => go({ ...search, date: d })}
        />
      )}
      {tab === "digest" && manager && (
        <DigestView date={date} onDate={(d) => go({ tab: "digest", date: d })} />
      )}
      {tab === "projects" && manager && <ProjectHoursView />}
    </div>
  );
}
