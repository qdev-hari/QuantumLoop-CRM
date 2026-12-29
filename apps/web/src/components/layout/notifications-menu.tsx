import { timeAgo } from "@crm/shared/time";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BellOff, BellRing, CheckCheck, Volume2, VolumeX } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/menu";
import { api, call } from "@/lib/api";
import { desktopPermission, playChime, requestDesktop, setSoundEnabled, soundEnabled } from "@/lib/notify";
import { cn } from "@/lib/utils";

export function NotificationsMenu({ children, count }: { children: React.ReactNode; count: number }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [sound, setSound] = useState(soundEnabled);
  const [permission, setPermission] = useState(desktopPermission);
  const { data, isLoading } = useQuery({
    queryKey: ["notifications"],
    queryFn: () => call(api.live.notifications.$get()),
    enabled: open,
  });

  const readAll = async () => {
    await call(api.live.notifications["read-all"].$post());
    qc.invalidateQueries({ queryKey: ["notifications"] });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="end" className="w-[min(92vw,380px)] p-0">
        <div className="flex items-center justify-between border-b border-line px-3.5 py-2.5">
          <p className="text-[14px] font-bold">Notifications</p>
          <div className="flex items-center gap-1">
            {count > 0 && (
              <Button size="sm" variant="ghost" onClick={readAll}>
                <CheckCheck /> Mark all read
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              aria-label={sound ? "Mute notification sound" : "Turn on notification sound"}
              title={sound ? "Mute notification sound" : "Turn on notification sound"}
              aria-pressed={sound}
              onClick={() => {
                setSoundEnabled(!sound);
                setSound(!sound);
                if (!sound) playChime();
              }}
            >
              {sound ? <Volume2 /> : <VolumeX />}
            </Button>
          </div>
        </div>
        {permission === "default" && (
          <button
            type="button"
            onClick={async () => setPermission(await requestDesktop())}
            className="flex w-full items-center gap-2 border-b border-line px-3.5 py-2 text-left text-[12.5px] font-semibold text-primary hover:bg-panel-tint"
          >
            <BellRing className="size-4 shrink-0" />
            Turn on desktop notifications for when this tab is in the background
          </button>
        )}
        {permission === "denied" && (
          <p className="border-b border-line px-3.5 py-2 text-[12px] text-soft">
            Desktop notifications are blocked for this site. Allow them from the lock icon in the address bar.
          </p>
        )}
        <div className="max-h-[60dvh] overflow-y-auto p-1">
          {isLoading && <p className="px-3 py-6 text-center text-[13px] text-soft">Loading…</p>}
          {data && data.notifications.length === 0 && (
            <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-[13.5px] text-soft">
              <BellOff className="size-6 text-faint" />
              Nothing new.
            </div>
          )}
          {data?.notifications.map((n) => (
            <button
              key={n.id}
              type="button"
              onClick={() => {
                setOpen(false);
                if (n.leadId) navigate({ to: "/leads/$id", params: { id: String(n.leadId) } });
                else if (n.taskId) navigate({ to: "/tasks/$id", params: { id: String(n.taskId) } });
                else if (n.caseId) navigate({ to: "/cases/$id", params: { id: String(n.caseId) } });
                else if (n.renewalId) navigate({ to: "/renewals/$id", params: { id: String(n.renewalId) } });
                else if (n.meetingId) navigate({ to: "/reminders", search: { meeting: n.meetingId } });
                else if (n.kind.startsWith("meeting_")) navigate({ to: "/reminders" });
                else if (
                  ["attendance_wfh", "attendance_request", "attendance_missing"].includes(n.kind ?? "")
                )
                  navigate({ to: "/attendance/team", search: { tab: "approvals" } });
                else if (n.kind.startsWith("attendance")) navigate({ to: "/attendance" });
                else if (n.kind === "recovery_digest")
                  navigate({ to: "/cases/daily", search: { tab: "team" } });
                else if (n.kind === "recovery_reminder")
                  navigate({ to: "/cases/daily", search: { tab: "day" } });
                else if (n.kind.startsWith("case_")) navigate({ to: "/cases" });
                else if (n.kind === "help_reply") navigate({ to: "/help" });
                else if (n.kind === "billing") navigate({ to: "/customize", search: { tab: "company" } });
                else if (n.kind === "teamwork_digest")
                  navigate({ to: "/team-work", search: { tab: "digest" } });
                else if (n.kind === "teamwork_reminder")
                  navigate({ to: "/team-work", search: { tab: "day" } });
              }}
              className={cn(
                "flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-panel-tint",
                !n.readAt && "bg-accent-soft/50",
              )}
            >
              <span
                className={cn(
                  "mt-1.5 size-2 shrink-0 rounded-full",
                  n.readAt ? "bg-transparent" : "bg-primary",
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-semibold">{n.title}</span>
                {n.body && <span className="line-clamp-2 block text-[12.5px] text-soft">{n.body}</span>}
                <span className="block text-[11.5px] text-faint">{timeAgo(n.createdAt)}</span>
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
