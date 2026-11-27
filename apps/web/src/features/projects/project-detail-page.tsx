import { PROJECT_STATUSES, PROJECT_TYPES, ROLE_LABELS, type Role, TASK_STATUSES } from "@crm/shared/enums";
import { durationLabel, longDate, timeAgo, todayIst } from "@crm/shared/time";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, ArrowLeft, Check, ChevronDown, ClipboardList, FileDown, Pencil } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { CountUp, FadeIn } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, EmptyState, Facts, Panel, PanelHeader } from "@/components/ui/display";
import { Field, Select } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu";
import { useOptimistic } from "@/lib/query";
import { cn, formatDateTime, plural } from "@/lib/utils";
import { Bar, money, PROJECT_STATUS_TONES, PriorityBadge, ProjectStatusBadge, TASK_STATUS_BAR } from "./bits";
import { NotesPanel } from "./notes-panel";
import {
  type ProjectDetail,
  projectFormOptionsQuery,
  projectQuery,
  reportUrl,
  setAttribution,
  setProjectStatus,
} from "./queries";

export function ProjectDetailPage({ id }: { id: number }) {
  const { data } = useSuspenseQuery(projectQuery(id));
  const p = data.project;
  const atRisk =
    !!p.targetDate && p.targetDate < todayIst() && p.status !== "Completed" && p.status !== "Cancelled";

  return (
    <>
      <PageHeader
        back={
          <Button asChild variant="link" size="sm" className="text-[13px]">
            <Link to="/projects" search={{}}>
              <ArrowLeft /> All projects
            </Link>
          </Button>
        }
        title={p.name}
        subtitle={
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
            {data.canManage ? <StatusMenu detail={data} /> : <ProjectStatusBadge status={p.status} />}
            <PriorityBadge priority={p.priority} />
            {p.projectType && <Badge>{p.projectType}</Badge>}
            <span className="min-w-0 truncate">{data.company?.name ?? "Internal project"}</span>
          </div>
        }
        actions={
          <>
            {data.canManage && (
              <Button asChild variant="secondary">
                <Link to="/projects/$id/edit" params={{ id: String(p.id) }}>
                  <Pencil /> Edit
                </Link>
              </Button>
            )}
            <Button asChild variant="secondary">
              <a href={reportUrl(p.id)} download>
                <FileDown /> Export report PDF
              </a>
            </Button>
            <Button asChild>
              <Link to="/tasks" search={{ project: p.id }}>
                <ClipboardList /> View tasks
              </Link>
            </Button>
          </>
        }
      />

      <FadeIn className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start">
        <div className="grid min-w-0 gap-4">
          <Overview detail={data} atRisk={atRisk} />
          <Progress detail={data} />
          <TimeAndBilling detail={data} />
          {data.assigned && data.note && <NotesPanel projectId={p.id} note={data.note} />}
        </div>
        <div className="grid min-w-0 gap-4">
          <Team detail={data} />
          {data.canManage && <Attribution detail={data} />}
          <Activity detail={data} />
        </div>
      </FadeIn>
    </>
  );
}

function StatusMenu({ detail }: { detail: ProjectDetail }) {
  const p = detail.project;
  const change = useOptimistic({
    mutationFn: (status: string) => setProjectStatus(p.id, status),
    apply: (status) => [
      [
        ["projects", "detail", p.id],
        (old: ProjectDetail) => ({ ...old, project: { ...old.project, status } }),
      ],
    ],
    invalidate: [["projects"]],
    success: (r) => (r.changed ? `Status set to ${r.status}.` : undefined),
  });
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={`Project status: ${p.status}. Change status`}
          className="inline-flex min-h-8 items-center rounded-full transition-transform active:scale-[0.97]"
        >
          <Badge tone={PROJECT_STATUS_TONES[p.status] ?? "neutral"} className="cursor-pointer pr-1.5">
            {p.status} <ChevronDown className="size-3.5" aria-hidden />
          </Badge>
        </button>
      </MenuTrigger>
      <MenuContent align="start">
        <MenuLabel>Project status</MenuLabel>
        {PROJECT_STATUSES.map((s) => (
          <MenuItem key={s} onSelect={() => s !== p.status && change.mutate(s)}>
            <span className={cn("size-4", s !== p.status && "invisible")}>
              <Check className="size-4" aria-hidden />
            </span>
            {s}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function Overview({ detail, atRisk }: { detail: ProjectDetail; atRisk: boolean }) {
  const p = detail.project;
  return (
    <Panel>
      <PanelHeader title="Project overview" />
      <div className="grid gap-4 p-4">
        {p.description && (
          <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{p.description}</p>
        )}
        <Facts
          items={[
            ["Client", detail.company?.name ?? "Internal project"],
            ["Project type", p.projectType ?? "Not set"],
            [
              "Project owner",
              <span key="owner" className="inline-flex min-w-0 items-center gap-2">
                <Avatar name={detail.manager.name} id={detail.manager.id} size="xs" />
                <span className="truncate">{detail.manager.name ?? "Unassigned"}</span>
              </span>,
            ],
            ["Budget", p.budget !== null ? money.format(p.budget) : ""],
            ["Start date", p.startDate ? longDate(p.startDate) : ""],
            [
              "Target date",
              p.targetDate ? (
                <span key="target" className={cn(atRisk && "font-semibold text-danger")}>
                  {longDate(p.targetDate)}
                  {atRisk && " · past target date"}
                </span>
              ) : (
                ""
              ),
            ],
            ["Progress", `${detail.tasks.completed}/${detail.tasks.total} tasks`],
            [
              "CRM lead",
              detail.lead ? (
                <Link
                  key="lead"
                  to="/leads/$id"
                  params={{ id: String(detail.lead.id) }}
                  className="text-link hover:underline"
                >
                  {detail.lead.name}
                </Link>
              ) : (
                ""
              ),
            ],
          ]}
        />
      </div>
    </Panel>
  );
}

function Progress({ detail }: { detail: ProjectDetail }) {
  const { total, completed, byStatus } = detail.tasks;
  const percent = total ? Math.round((completed / total) * 100) : 0;
  const rows = TASK_STATUSES.map((s) => [s, byStatus[s] ?? 0] as const).filter(([, n]) => n > 0);
  return (
    <Panel>
      <PanelHeader
        title="Progress"
        description={total ? `${completed} of ${plural(total, "task")} complete` : "No tasks yet"}
        actions={
          <span className="tabular text-[22px] font-bold leading-none">
            <CountUp value={percent} format={(n) => `${Math.round(n)}%`} />
          </span>
        }
      />
      <div className="grid gap-4 p-4">
        <Bar
          fraction={total ? completed / total : 0}
          className="h-2.5"
          label={`${percent}% of tasks complete`}
        />
        {rows.length > 0 ? (
          <ul className="grid gap-2" aria-label="Tasks by status">
            {rows.map(([status, n]) => (
              <li
                key={status}
                className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_3rem] items-center gap-3 text-[13px]"
              >
                <span className="flex min-w-0 items-center gap-2 font-semibold text-soft">
                  <span
                    className={cn("size-2.5 shrink-0 rounded-full", TASK_STATUS_BAR[status])}
                    aria-hidden
                  />
                  <span className="truncate">{status}</span>
                </span>
                <Bar fraction={n / total} barClassName={TASK_STATUS_BAR[status]} />
                <span className="tabular text-right font-bold">{n}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13.5px] text-soft">
            No tasks have been added to this project yet.{" "}
            <Link
              to="/tasks"
              search={{ project: detail.project.id }}
              className="font-semibold text-link hover:underline"
            >
              Open tasks
            </Link>
          </p>
        )}
      </div>
    </Panel>
  );
}

function TimeAndBilling({ detail }: { detail: ProjectDetail }) {
  const { people, trackedSeconds, estimatedSeconds, over } = detail.time;
  const max = Math.max(1, ...people.map((x) => x.seconds));
  const billing = detail.billing;
  return (
    <Panel>
      <PanelHeader title="Time and billing" />
      <div className="grid gap-5 p-4">
        <div className="grid gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[12px] font-semibold text-faint">Time tracked</span>
            <span className={cn("tabular text-[14px] font-semibold", over && "text-danger")}>
              {trackedSeconds ? durationLabel(trackedSeconds) : "None yet"}
              {estimatedSeconds > 0 && (
                <span className="font-medium text-soft"> of {durationLabel(estimatedSeconds)} estimated</span>
              )}
            </span>
          </div>
          {estimatedSeconds > 0 && (
            <Bar
              fraction={trackedSeconds / estimatedSeconds}
              barClassName={over ? "bg-danger" : "bg-accent"}
              label={`${durationLabel(trackedSeconds)} tracked of ${durationLabel(estimatedSeconds)} estimated`}
            />
          )}
          {over && (
            <p className="flex items-center gap-1.5 text-[13px] font-semibold text-danger" role="note">
              <AlertTriangle className="size-4" aria-hidden />
              Over the estimate by {durationLabel(trackedSeconds - estimatedSeconds)}.
            </p>
          )}
        </div>

        {people.length > 0 && (
          <ul className="grid gap-2.5" aria-label="Time by person">
            {people.map((x) => (
              <li key={x.userId ?? `former-${x.name}`} className="grid gap-1">
                <div className="flex min-w-0 items-center gap-2 text-[13px]">
                  <Avatar name={x.name} id={x.userId} size="xs" />
                  <span className="min-w-0 flex-1 truncate font-semibold">{x.name}</span>
                  <span className="tabular font-bold">{durationLabel(x.seconds)}</span>
                </div>
                <Bar fraction={x.seconds / max} barClassName="bg-accent" className="h-1.5" />
              </li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-4">
          <span className="text-[12px] font-semibold text-faint">Budget</span>
          <span className="tabular text-[14px] font-semibold">
            {detail.project.budget !== null ? money.format(detail.project.budget) : "Not set"}
          </span>
        </div>

        {billing && billing.invoices.length > 0 && (
          <div className="grid gap-3">
            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
              <div className="rounded-control bg-panel-tint p-3">
                <p className="text-[12px] font-semibold text-faint">Invoiced to {detail.company?.name}</p>
                <p className="tabular mt-0.5 text-[18px] font-bold">{money.format(billing.invoiced)}</p>
              </div>
              <div className="rounded-control bg-panel-tint p-3">
                <p className="text-[12px] font-semibold text-faint">Received</p>
                <p className="tabular mt-0.5 text-[18px] font-bold text-success">
                  {money.format(billing.received)}
                </p>
              </div>
            </div>
            <p className="text-[12.5px] text-soft">All invoices to this client, not only this project.</p>
            <ul
              className="divide-y divide-line rounded-control border border-line"
              aria-label="Invoices to this client"
            >
              {billing.invoices.map((inv) => (
                <li
                  key={inv.id}
                  className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-[13px]"
                >
                  <Link
                    to="/invoices/$id"
                    params={{ id: String(inv.id) }}
                    className="min-w-0 truncate font-semibold text-link hover:underline"
                  >
                    {inv.invoiceNo}
                  </Link>
                  <span className="text-soft">{inv.invoiceDate}</span>
                  <span className="tabular ml-auto font-bold">{money.format(inv.totalAmount ?? 0)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Panel>
  );
}

function Team({ detail }: { detail: ProjectDetail }) {
  return (
    <Panel>
      <PanelHeader title="Project team" description={plural(detail.members.length, "person", "people")} />
      {detail.members.length ? (
        <ul className="grid gap-0.5 p-2">
          {detail.members.map((m) => (
            <li key={m.id} className="flex min-w-0 items-center gap-3 rounded-md px-2 py-1.5">
              <Avatar name={m.name} id={m.id} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-semibold">{m.name}</span>
                <span className="block truncate text-[12px] text-faint">
                  {ROLE_LABELS[m.role as Role] ?? m.role}
                </span>
              </span>
              {m.id === detail.manager.id && <Badge tone="accent">Owner</Badge>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-4 text-[13.5px] text-soft">No team members yet.</p>
      )}
    </Panel>
  );
}

function Attribution({ detail }: { detail: ProjectDetail }) {
  const p = detail.project;
  const options = useQuery(projectFormOptionsQuery);
  const [companyId, setCompanyId] = useState(p.companyId ? String(p.companyId) : "");
  const [projectType, setProjectType] = useState(p.projectType ?? "");
  const dirty =
    companyId !== (p.companyId ? String(p.companyId) : "") || projectType !== (p.projectType ?? "");
  const save = useOptimistic({
    mutationFn: () => setAttribution(p.id, { companyId: companyId ? Number(companyId) : null, projectType }),
    apply: () => {
      const company = companyId ? options.data?.companies.find((c) => String(c.id) === companyId) : undefined;
      return [
        [
          ["projects", "detail", p.id],
          (old: ProjectDetail) => ({
            ...old,
            project: { ...old.project, companyId: company ? company.id : null, projectType },
            company: company ? { id: company.id, name: company.name } : null,
          }),
        ],
      ];
    },
    invalidate: [["projects"]],
    success: (r) => r.message || undefined,
  });
  return (
    <Panel>
      <PanelHeader title="Client and type" />
      <form
        className="grid gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Client company">
          {(f) => (
            <Select
              {...f}
              value={companyId}
              onChange={(e) => setCompanyId(e.target.value)}
              placeholder="Internal project (no client)"
            >
              {(
                options.data?.companies ??
                (p.companyId ? [{ id: p.companyId, name: detail.company?.name ?? "" }] : [])
              ).map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Project type" required>
          {(f) => (
            <Select
              {...f}
              required
              value={projectType}
              onChange={(e) => setProjectType(e.target.value)}
              placeholder={p.projectType ? undefined : "Choose a type"}
              options={PROJECT_TYPES}
            />
          )}
        </Field>
        <div className="flex justify-end">
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={!dirty || !projectType}
            loading={save.isPending}
          >
            Save
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function Activity({ detail }: { detail: ProjectDetail }) {
  return (
    <Panel>
      <PanelHeader title="Activity" description="The latest 30 project updates" />
      {detail.activities.length ? (
        <ol className="grid gap-0 p-4">
          {detail.activities.map((a, i) => (
            <li key={a.id} className="relative grid grid-cols-[auto_minmax(0,1fr)] gap-3 pb-4 last:pb-0">
              <span className="relative flex justify-center">
                <span className="mt-1.5 size-2 rounded-full bg-accent" aria-hidden />
                {i < detail.activities.length - 1 && (
                  <span className="absolute top-4 bottom-[-6px] w-px bg-line" aria-hidden />
                )}
              </span>
              <div className="min-w-0">
                <p className="text-[13.5px] font-semibold">{a.event}</p>
                {a.detail && <p className="break-words text-[13px] text-soft">{a.detail}</p>}
                <p className="mt-0.5 text-[12px] text-faint">
                  {a.userName ?? "System"} ·{" "}
                  <time dateTime={String(a.createdAt)} title={formatDateTime(a.createdAt)}>
                    {timeAgo(a.createdAt)}
                  </time>
                </p>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState title="No project updates yet." className="py-8" />
      )}
    </Panel>
  );
}
