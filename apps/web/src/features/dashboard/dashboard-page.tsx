import type { ModuleKey } from "@crm/shared/access";
import { isClosed } from "@crm/shared/records";
import { dueView, shortDate } from "@crm/shared/time";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, CalendarCheck, Phone, TrendingUp } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { navFor } from "@/components/layout/nav";
import { NavIcon } from "@/components/layout/nav-icons";
import { CountUp, quick, Stagger, StaggerItem, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel, PanelHeader, StageBadge } from "@/components/ui/display";
import { Segmented } from "@/components/ui/segmented";
import { AttendanceToday } from "@/features/attendance/dashboard-card";
import { Celebrations } from "@/features/profile/celebrations";
import { RenewalsAttention } from "@/features/renewals/extras";
import { TeamWorkToday } from "@/features/teamwork/dashboard-card";
import { useCompany, useMe } from "@/lib/auth";
import { useLeadNames, useLeadSetup, useNames } from "@/lib/setup";
import { cn, formatTime, plural } from "@/lib/utils";
import { type Dashboard, dashboardQuery } from "./queries";

function Stat({
  label,
  value,
  hint,
  suffix,
}: {
  label: string;
  value: number;
  hint?: React.ReactNode;
  suffix?: string;
}) {
  return (
    <Panel className="p-4 sm:p-5">
      <p className="text-[13px] font-semibold text-soft">{label}</p>
      <p className="tabular mt-1 text-[30px] font-bold leading-none tracking-tight sm:text-[34px]">
        <CountUp
          value={value}
          format={(n) => (suffix ? `${n.toFixed(1)}${suffix}` : Math.round(n).toLocaleString("en-IN"))}
        />
      </p>
      {hint && <p className="mt-1.5 text-[12.5px] text-faint">{hint}</p>}
    </Panel>
  );
}

function TrendChart({ trend }: { trend: Dashboard["trend"] }) {
  const reduce = useReducedMotion();
  const names = useLeadNames();
  const max = Math.max(0, ...trend.map((t) => t.count));
  const total = trend.reduce((a, t) => a + t.count, 0);
  const [hover, setHover] = useState<number | null>(null);
  // Coordinates in a 1000 × 240 box with 12 units of headroom, as in Flask (app.py L1245).
  const pts = trend.map((t, i) => ({ x: (i * 1000) / 29, y: max ? 240 - (t.count / max) * 228 : 240 }));
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const area = `${line} L1000,240 L0,240 Z`;
  const h = hover !== null ? trend[hover] : null;
  return (
    <Panel>
      <PanelHeader
        title={`${names.Many} added`}
        description={`${plural(total, names.one, names.many)} in the last 30 days`}
        actions={
          h ? (
            <span className="tabular text-[13px] font-semibold text-soft">
              {shortDate(h.day)}: {h.count}
            </span>
          ) : null
        }
      />
      <div className="px-2 pb-2 pt-4 sm:px-4">
        <svg
          viewBox="0 0 1000 250"
          className="h-44 w-full overflow-visible sm:h-52"
          preserveAspectRatio="none"
          role="img"
          aria-label={`${names.Many} added per day over the last 30 days, ${total} in total`}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setHover(Math.max(0, Math.min(29, Math.round(((e.clientX - r.left) / r.width) * 29))));
          }}
        >
          <defs>
            <linearGradient id="trend-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[60, 120, 180].map((y) => (
            <line
              key={y}
              x1="0"
              x2="1000"
              y1={y}
              y2={y}
              stroke="var(--line)"
              strokeDasharray="4 6"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <motion.path
            d={area}
            fill="url(#trend-fill)"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.6 }}
          />
          <motion.path
            d={line}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2.25}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            initial={reduce ? false : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          />
          {hover !== null && (
            <>
              <line
                x1={pts[hover]!.x}
                x2={pts[hover]!.x}
                y1={0}
                y2={240}
                stroke="var(--line-strong)"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={pts[hover]!.x}
                cy={pts[hover]!.y}
                r={5}
                fill="var(--panel)"
                stroke="var(--accent)"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
        </svg>
        <div className="flex justify-between px-1 text-[11.5px] text-faint">
          <span>{shortDate(trend[0]?.day)}</span>
          <span>{shortDate(trend[14]?.day)}</span>
          <span>Today</span>
        </div>
      </div>
    </Panel>
  );
}

function Pipeline({ data }: { data: Dashboard }) {
  const { stages } = useLeadSetup();
  const names = useLeadNames();
  const max = Math.max(1, ...stages.map((s) => data.stageCounts[s.key] ?? 0));
  return (
    <Panel>
      <PanelHeader
        title="Pipeline"
        description={`${plural(data.open, `open ${names.one}`, `open ${names.many}`)} of ${data.total}`}
        actions={
          <Button asChild variant="ghost" size="sm">
            <Link to="/leads/kanban">
              Board <ArrowUpRight />
            </Link>
          </Button>
        }
      />
      <Stagger as="ul" className="grid gap-2 p-4">
        {stages.map(({ key: s, label }) => {
          const n = data.stageCounts[s] ?? 0;
          const share = data.total ? Math.round((n / data.total) * 100) : 0;
          return (
            <StaggerItem as="li" key={s}>
              <Link
                to="/leads"
                search={{ stage: s }}
                className="group grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_3.5rem] items-center gap-3 rounded-md px-1 py-0.5 transition-colors hover:bg-panel-tint"
              >
                <span className="truncate text-[13px] font-semibold text-soft group-hover:text-ink">
                  {label}
                </span>
                <span className="h-2 overflow-hidden rounded-full bg-panel-tint">
                  <motion.span
                    className="block h-full origin-left rounded-full bg-accent"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: n / max }}
                    transition={{ ...quick, duration: 0.6 }}
                    style={{ width: "100%" }}
                  />
                </span>
                <span className="tabular text-right text-[13px] font-bold">
                  {n} <span className="font-medium text-faint">{share}%</span>
                </span>
              </Link>
            </StaggerItem>
          );
        })}
      </Stagger>
    </Panel>
  );
}

function FollowUps({ data }: { data: Dashboard }) {
  const config = useLeadSetup();
  const [tab, setTab] = useState<"today" | "overdue">(
    data.followupsToday.length || !data.followupsOverdue.length ? "today" : "overdue",
  );
  const rows = tab === "today" ? data.followupsToday : data.followupsOverdue;
  return (
    <Panel>
      <PanelHeader
        title="Follow-ups"
        description={`${data.followupsToday.length + data.followupsOverdue.length} due`}
        actions={
          <Segmented
            label="Follow-ups"
            size="sm"
            value={tab}
            onChange={setTab}
            options={[
              { value: "today", label: "Today", count: data.followupsToday.length },
              { value: "overdue", label: "Overdue", count: data.followupsOverdue.length },
            ]}
          />
        }
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={<CalendarCheck />}
          title={tab === "today" ? "Nothing due today" : "Nothing overdue"}
          className="py-10"
        >
          Follow-up dates you set on {config.names.many.toLowerCase()} appear here.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((l) => {
            const due = dueView(l.followUpDate, isClosed(config, l.stage));
            return (
              <li key={l.id}>
                <Link
                  to="/leads/$id"
                  params={{ id: String(l.id) }}
                  className="flex min-w-0 items-center gap-3 px-4 py-3 transition-colors hover:bg-panel-tint"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{l.name}</p>
                    <p className="truncate text-[12.5px] text-soft">{l.companyName ?? "No company"}</p>
                  </div>
                  <StageBadge stage={l.stage} className="hidden sm:inline-flex" />
                  <Badge tone={due?.overdue ? "danger" : "warning"}>{due?.label}</Badge>
                  <a
                    href={`tel:${l.phone}`}
                    onClick={(e) => e.stopPropagation()}
                    className="grid size-8 shrink-0 place-items-center rounded-full text-soft hover:bg-accent-soft hover:text-accent"
                    aria-label={`Call ${l.name}`}
                  >
                    <Phone className="size-4" />
                  </a>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function ManagerBlocks({ m, highlights }: { m: NonNullable<Dashboard["manager"]>; highlights: string[] }) {
  const names = useLeadNames();
  const { modules } = useMe();
  const has = (m: ModuleKey) => modules.includes(m);
  if (!has("leads") && !has("field_visits")) return null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))] 2xl:grid-cols-[repeat(3,minmax(0,1fr))]">
      {has("leads") && (
        <>
          <Panel>
            <PanelHeader
              title="Telecaller team"
              description={`Today's calls and the ${names.many} each person owns`}
            />
            {m.team.length === 0 ? (
              <EmptyState title="No telecallers yet" className="py-8" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px] text-[13.5px]">
                  <thead>
                    <tr className="text-left text-[12px] font-semibold text-faint">
                      <th className="px-4 py-2">Name</th>
                      <th className="px-2 py-2 text-right">Calls today</th>
                      <th className="px-2 py-2 text-right">{names.Many} owned</th>
                      {highlights.map((h) => (
                        <th key={h} className="px-2 py-2 text-right last:pr-4">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {m.team.map((t) => (
                      <tr key={t.id} className="tabular">
                        <td className="px-4 py-2.5 font-semibold">{t.name}</td>
                        <td className="px-2 py-2.5 text-right">{t.callsToday}</td>
                        <td className="px-2 py-2.5 text-right">{t.leadsOwned}</td>
                        {t.counts.map((n, i) => (
                          <td key={highlights[i]} className="px-2 py-2.5 text-right last:pr-4">
                            {n}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          <Panel>
            <PanelHeader title="This month" description={`All ${names.many} created since the 1st`} />
            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-px bg-line">
              {[[names.Many, m.month.total, ""], ...m.month.shares.map((x) => [x.label, x.pct, "%"])].map(
                ([label, value, suffix]) => (
                  <div key={label as string} className="bg-panel p-4">
                    <p className="text-[12.5px] font-semibold text-soft">{label}</p>
                    <p className="tabular mt-0.5 text-[24px] font-bold">
                      <CountUp
                        value={value as number}
                        format={(n) => (suffix ? `${n.toFixed(1)}%` : Math.round(n).toString())}
                      />
                    </p>
                  </div>
                ),
              )}
            </div>
          </Panel>
        </>
      )}
      {has("field_visits") && (
        <Panel>
          <PanelHeader
            title="Field sales today"
            actions={
              <Button asChild variant="ghost" size="sm">
                <Link to="/field-visits">
                  Open <ArrowUpRight />
                </Link>
              </Button>
            }
          />
          <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-px border-b border-line bg-line">
            {[
              ["Scheduled today", m.visits.scheduledToday],
              ["Completed today", m.visits.completedToday],
              ["Awaiting review", m.visits.reviewPending],
              ["Follow-ups due", m.visits.followupsDue],
            ].map(([label, value]) => (
              <div key={label as string} className="bg-panel p-4">
                <p className="text-[12.5px] font-semibold text-soft">{label}</p>
                <p className="tabular mt-0.5 text-[24px] font-bold">
                  <CountUp value={value as number} />
                </p>
              </div>
            ))}
          </div>
          {m.sessions.length > 0 && (
            <ul className="divide-y divide-line">
              {m.sessions.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-2.5 text-[13.5px]">
                  <span
                    className={cn(
                      "size-2 rounded-full",
                      s.status === "active" ? "bg-success" : "bg-line-strong",
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {s.executiveName ?? "Former user"}
                  </span>
                  <span className="tabular text-soft">
                    {formatTime(s.startedAt)}–{s.endedAt ? formatTime(s.endedAt) : "now"}
                  </span>
                  <Badge>{plural(s.visitCount, "visit")}</Badge>
                </li>
              ))}
            </ul>
          )}
          {m.outcomes.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-t border-line px-4 py-3">
              {m.outcomes.map((o) => (
                <Badge key={o.outcome ?? ""} tone="accent">
                  {o.outcome} · {o.count}
                </Badge>
              ))}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

/** For people without Leads: where they can go, instead of an empty pipeline. */
function Shortcuts() {
  const items = navFor(useMe(), { leads: useLeadNames(), cases: useNames("case") })
    .flatMap((s) => s.items)
    .filter((i) => i.to !== "/");
  return (
    <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:gap-4 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
      {items.map((i) => (
        <Link
          key={i.to}
          to={i.to as "/"}
          className="flex min-w-0 items-center gap-3 rounded-panel border border-line bg-panel p-4 font-semibold shadow-card transition-colors hover:bg-panel-tint"
        >
          <NavIcon name={i.glyph} />
          <span className="min-w-0 truncate">{i.label}</span>
        </Link>
      ))}
    </div>
  );
}

export function DashboardPage() {
  const { data } = useSuspenseQuery(dashboardQuery);
  const me = useMe();
  const company = useCompany();
  const names = useLeadNames();
  const sales = me.modules.includes("leads");
  const followFirst = me.role === "telecaller"; // telecallers see follow-ups above the chart (SPEC 4)

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle={sales ? "Here's where your pipeline stands today." : `Today at ${company.name}.`}
        actions={
          sales && (
            <>
              <Button asChild>
                <Link to="/leads/add">+ Add {names.one}</Link>
              </Button>
              <Button asChild variant="secondary">
                <Link to="/leads">All {names.many}</Link>
              </Button>
            </>
          )
        }
      />
      <div className="grid gap-4">
        {sales ? (
          <>
            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:gap-4 lg:grid-cols-[repeat(4,minmax(0,1fr))]">
              <Stat label={`Open ${names.many}`} value={data.open} hint={`${data.total} in total`} />
              <Stat label="Added today" value={data.addedToday} />
              <Stat label="Last 7 days" value={data.addedWeek} hint={`${names.Many} added`} />
              <Stat
                label="Conversion"
                value={data.conversionRate}
                suffix="%"
                hint={
                  <span className="inline-flex items-center gap-1">
                    <TrendingUp className="size-3.5" /> Won ÷ all {names.many}
                  </span>
                }
              />
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <div className={cn("grid gap-4", followFirst && "order-2 lg:order-none")}>
                {followFirst ? <FollowUps data={data} /> : <TrendChart trend={data.trend} />}
                {followFirst ? <TrendChart trend={data.trend} /> : <FollowUps data={data} />}
              </div>
              <Pipeline data={data} />
            </div>
          </>
        ) : (
          <Shortcuts />
        )}
        <AttendanceToday />
        <TeamWorkToday />
        {data.manager && <ManagerBlocks m={data.manager} highlights={data.highlights} />}
        <RenewalsAttention />
        <Celebrations />
      </div>
    </>
  );
}
