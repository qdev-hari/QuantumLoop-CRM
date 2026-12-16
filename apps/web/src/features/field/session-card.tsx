import { FIELD_WORK_AUTO_END } from "@crm/shared/enums";
import { nowTimeIst } from "@crm/shared/time";
import { useNavigate } from "@tanstack/react-router";
import { Clock, Moon, Play, Square, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { motion, quick, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Panel } from "@/components/ui/display";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import type { VisitsData, WorkSession } from "./api";
import { sessionDuration, sessionRange } from "./status";

/** Re-render every minute so running durations stay current. */
export function useMinuteTick() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function setSession(old: VisitsData | undefined, session: WorkSession | null) {
  return old ? { ...old, sessionToday: session } : old;
}

/** Today's field work for an executive: Start my day / End my day (SPEC 8.2). */
export function SessionCard({ session }: { session: WorkSession | null }) {
  const now = useMinuteTick();
  const reduce = useReducedMotion();
  const navigate = useNavigate();
  const tooLate = nowTimeIst(new Date(now)) >= FIELD_WORK_AUTO_END;

  const start = useOptimistic({
    mutationFn: () => call(api.field.sessions.$post()),
    apply: () => [
      [
        ["field", "visits"],
        (old: VisitsData) =>
          setSession(old, {
            id: -1,
            userId: null,
            workDate: old.today,
            startedAt: new Date().toISOString(),
            endedAt: null,
            endSource: null,
            status: "active",
            createdAt: new Date().toISOString(),
          }),
      ],
    ],
    invalidate: [["field"]],
    success: (r) => r.message,
  });

  const end = useOptimistic({
    mutationFn: () => call(api.field.sessions.current.end.$post()),
    apply: () => [
      [
        ["field", "visits"],
        (old: VisitsData) =>
          old.sessionToday
            ? setSession(old, {
                ...old.sessionToday,
                status: "closed",
                endedAt: new Date().toISOString(),
                endSource: "executive",
              })
            : old,
      ],
    ],
    invalidate: [["field"]],
    success: (r) => r.message,
    silent: true,
  });

  const endDay = async () => {
    const ok = await confirmAction({
      title: "End field work for today?",
      description: "You can't start another session today once it's ended.",
      confirmLabel: "End my day",
      danger: true,
    });
    if (!ok) return;
    end.mutate(undefined, {
      onError: (err) => {
        const visitId = err instanceof ApiError ? Number(err.extra.visitId) : NaN;
        if (Number.isFinite(visitId) && visitId > 0) {
          toast.error(errorMessage(err), {
            action: {
              label: "Open visit",
              onClick: () => navigate({ to: "/field-visits/$id", params: { id: String(visitId) } }),
            },
          });
          navigate({ to: "/field-visits/$id", params: { id: String(visitId) } });
        } else toast.error(errorMessage(err));
      },
    });
  };

  const active = session?.status === "active";
  const closed = session && !active;
  const auto = session?.endSource === "system_assumed";

  return (
    <Panel
      className={cn(
        "relative mb-5 overflow-hidden p-4 sm:p-5",
        active && "border-transparent bg-[color-mix(in_srgb,var(--success)_5%,var(--panel))]",
      )}
      aria-label="Today's field work"
    >
      <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-center">
        <div
          className={cn(
            "grid size-12 shrink-0 place-items-center rounded-full [&_svg]:size-6",
            active
              ? "bg-success-soft text-success"
              : closed
                ? "bg-panel-tint text-soft"
                : "bg-accent-soft text-accent",
          )}
          aria-hidden
        >
          {active ? (
            <motion.span
              animate={reduce ? undefined : { scale: [1, 1.12, 1] }}
              transition={{ duration: 2.4, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }}
            >
              <Sun />
            </motion.span>
          ) : closed ? (
            <Moon />
          ) : (
            <Clock />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[16px] font-bold">Today's field work</h2>
            {active && <Badge tone="success">Active</Badge>}
            {closed && <Badge>Closed</Badge>}
          </div>
          <motion.div
            key={session?.status ?? "none"}
            initial={{ opacity: 0, y: reduce ? 0 : 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={quick}
          >
            {!session && (
              <p className="mt-1 text-[13.5px] text-soft">
                {tooLate
                  ? "Field work can't be started after the 6:30 p.m. automatic close time. Start again tomorrow."
                  : "Start your day before creating or checking in to a visit. Sessions close automatically at 6:30 p.m."}
              </p>
            )}
            {active && (
              <p className="tabular mt-1 text-[14px] font-semibold text-ink">
                {sessionRange(session)} · {sessionDuration(session.startedAt, null, now)}
                <span className="block text-[12.5px] font-normal text-soft">
                  Closes automatically at 6:30 p.m.
                </span>
              </p>
            )}
            {closed && (
              <div className="mt-1 text-[13.5px]">
                <p className="tabular font-semibold">
                  {sessionRange(session)} · {sessionDuration(session.startedAt, session.endedAt)}
                </p>
                <p className="text-soft">
                  {auto
                    ? "Ended by the system at 6:30 p.m. — the day wasn't ended by hand, so it closed automatically. Visits still checked in can be completed."
                    : "Ended by you. A new session can be started tomorrow."}
                </p>
              </div>
            )}
          </motion.div>
        </div>
        <div className="flex shrink-0 [&>*]:w-full sm:[&>*]:w-auto">
          {!session && (
            <Button size="lg" onClick={() => start.mutate()} loading={start.isPending} disabled={tooLate}>
              <Play /> Start my day
            </Button>
          )}
          {active && (
            <Button
              size="lg"
              variant="danger"
              onClick={endDay}
              loading={end.isPending}
              disabled={session.id < 0}
            >
              <Square /> End my day
            </Button>
          )}
        </div>
      </div>
    </Panel>
  );
}
