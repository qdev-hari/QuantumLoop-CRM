import { clockLabel } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { spring } from "@/components/motion";
import { call, send } from "@/lib/api";
import { useMe } from "@/lib/auth";

export type RunningTimer = { id: number; taskId: number; title: string; startedAt: string } | null;

export const timerQuery = {
  queryKey: ["timer"],
  queryFn: () => call(send("/api/tasks/timer")) as Promise<{ running: RunningTimer }>,
  staleTime: 60_000,
};

/** The running task timer, shown in the top bar on every screen (SPEC 12.6). */
export function TimerChip() {
  // Roles without Tasks would only get a refusal on every page.
  const me = useMe();
  const { data } = useQuery({ ...timerQuery, enabled: me.modules.includes("tasks") });
  const running = data?.running ?? null;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [running]);
  return (
    <AnimatePresence initial={false}>
      {running && (
        <motion.div
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.8 }}
          transition={spring}
        >
          <Link
            to="/tasks/$id"
            params={{ id: String(running.taskId) }}
            className="flex h-8 w-full min-w-0 items-center gap-2 rounded-control bg-success-soft px-2.5 text-[12.5px] font-bold text-success"
            title={`Timer running on ${running.title}`}
          >
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60 motion-reduce:hidden" />
              <span className="relative inline-flex size-2 rounded-full bg-success" />
            </span>
            <span className="tabular">
              {clockLabel((now - new Date(running.startedAt).getTime()) / 1000)}
            </span>
            <span className="min-w-0 truncate font-semibold">{running.title}</span>
          </Link>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
