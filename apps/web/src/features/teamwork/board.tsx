import { DAY_STATUS } from "@crm/shared/attendance";
import { timeAgo } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Building2, House, Timer } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, EmptyState, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { api, call } from "@/lib/api";
import { oversees, useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { type BoardPerson, boardQuery, hours, statusQuery } from "./queries";

const KEYS = [["team-work"]];

/** "What are you working on?": a project you are part of and/or a short note. */
export function StatusBox({ compact = false, onDone }: { compact?: boolean; onDone?: () => void }) {
  const { data } = useQuery(statusQuery);
  const [projectId, setProjectId] = useState<string>("");
  const [note, setNote] = useState("");
  useEffect(() => {
    setProjectId(data?.status?.projectId ? String(data.status.projectId) : "");
    setNote(data?.status?.note ?? "");
  }, [data]);
  const save = useOptimistic({
    mutationFn: () =>
      call(api["team-work"].status.$put({ json: { projectId: projectId ? Number(projectId) : null, note } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: onDone,
  });
  const clear = useOptimistic({
    mutationFn: () => call(api["team-work"].status.$delete()),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: onDone,
  });
  return (
    <form
      className={cn("flex min-w-0 flex-wrap items-end gap-2", compact ? "" : "p-4")}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(undefined);
      }}
    >
      <Select
        className="w-full sm:w-56"
        value={projectId}
        onChange={(e) => setProjectId(e.target.value)}
        aria-label="Project"
      >
        <option value="">No project</option>
        {data?.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <Input
        className="min-w-0 flex-1 basis-48"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="e.g. Client call about the content"
        maxLength={140}
        aria-label="What you are working on"
      />
      <Button type="submit" loading={save.isPending}>
        Set
      </Button>
      {data?.status && (
        <Button
          type="button"
          variant="ghost"
          loading={clear.isPending}
          onClick={() => clear.mutate(undefined)}
        >
          Clear
        </Button>
      )}
    </form>
  );
}

function WorkingLine({ p }: { p: BoardPerson }) {
  const w = p.working;
  if (w.source === "none") return <p className="text-[13px] text-faint">No activity today</p>;
  const taskText = w.task ? (w.task.title ?? "a task") : null;
  return (
    <div className="min-w-0">
      {w.project && <p className="truncate text-[13.5px] font-semibold">{w.project.name}</p>}
      <p className="truncate text-[13px] text-soft">
        {w.source === "timer" && (
          <>
            <Timer className="mr-1 inline size-3.5 text-success" aria-hidden />
            {taskText} · {hours(Math.round((Date.now() - new Date(w.since!).getTime()) / 1000))}
          </>
        )}
        {w.source === "status" && (w.note || "Working on this project")}
        {w.source === "last" && (
          <>
            {w.activity}
            {taskText ? ` · ${taskText}` : ""} · {timeAgo(w.since)}
          </>
        )}
      </p>
      {w.source === "timer" && w.note && <p className="truncate text-[12.5px] text-faint">{w.note}</p>}
    </div>
  );
}

function PersonCard({ p }: { p: BoardPerson }) {
  const me = useMe();
  const att = p.attendance;
  return (
    <Panel
      className={cn(
        "flex min-w-0 flex-col gap-3 p-4",
        p.working.source === "timer" && "ring-1 ring-success/40",
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <Avatar id={p.id} name={p.name} presence />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14.5px] font-bold">{p.name}</p>
          {att && DAY_STATUS[att.status].label && (
            <p className="flex items-center gap-1 text-[12px] text-soft">
              {att.mode === "wfh" ? (
                <House className="size-3.5" aria-hidden />
              ) : att.mode === "office" ? (
                <Building2 className="size-3.5" aria-hidden />
              ) : null}
              {DAY_STATUS[att.status].label}
              {att.mode && !att.punchedIn ? " · punched out" : ""}
            </p>
          )}
        </div>
        {p.working.source === "timer" && <Badge tone="success">Working</Badge>}
        {p.idle && <Badge tone="warning">Idle</Badge>}
      </div>
      <WorkingLine p={p} />
      {(oversees(me, "team_work") || me.id === p.id) && (
        <Link
          to="/team-work"
          search={{ tab: "day", user: p.id }}
          className="mt-auto text-[12.5px] font-semibold text-link hover:underline"
        >
          See {me.id === p.id ? "my" : "their"} day →
        </Link>
      )}
    </Panel>
  );
}

type Where = "all" | "office" | "wfh" | "working";

export function NowBoard() {
  const { data } = useQuery(boardQuery);
  const [where, setWhere] = useState<Where>("all");
  const [project, setProject] = useState("");
  const projects = useMemo(() => {
    const map = new Map<number, string>();
    for (const p of data?.people ?? [])
      if (p.working.project) map.set(p.working.project.id, p.working.project.name);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data]);
  const people = (data?.people ?? []).filter(
    (p) =>
      (where === "all" ||
        (where === "working" && p.working.source === "timer") ||
        (where !== "working" && p.attendance?.mode === where && p.attendance.punchedIn)) &&
      (!project || String(p.working.project?.id ?? "") === project),
  );
  return (
    <div className="grid gap-4">
      <Panel>
        <PanelHeader
          title="What are you working on?"
          description="A running task timer shows automatically. Set this for work without a timer; it lasts for today."
        />
        <StatusBox />
      </Panel>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={where}
          onChange={setWhere}
          options={[
            { value: "all", label: "Everyone" },
            { value: "working", label: "Timing a task" },
            { value: "office", label: "In office" },
            { value: "wfh", label: "WFH" },
          ]}
        />
        <Select
          className="w-56"
          value={project}
          onChange={(e) => setProject(e.target.value)}
          aria-label="Project"
        >
          <option value="">All projects</option>
          {projects.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </div>
      {!data ? (
        <Skeleton className="h-64" />
      ) : !people.length ? (
        <Panel>
          <EmptyState title="Nobody matches" />
        </Panel>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] xl:grid-cols-[repeat(3,minmax(0,1fr))]">
          {people.map((p) => (
            <PersonCard key={p.id} p={p} />
          ))}
        </div>
      )}
    </div>
  );
}
