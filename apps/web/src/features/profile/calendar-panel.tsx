import { timeAgo } from "@crm/shared/time";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { CalendarCheck, RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Panel, PanelHeader } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";

export const calendarQuery = queryOptions({
  queryKey: ["calendar"],
  queryFn: () => call(api.calendar.$get()),
  // Shows the minute job's progress after connecting.
  refetchInterval: 30_000,
});

const STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" }> = {
  active: { label: "Syncing", tone: "success" },
  error: { label: "Retrying", tone: "warning" },
  reconnect: { label: "Reconnect needed", tone: "danger" },
  removed: { label: "Calendar deleted in Google", tone: "danger" },
};

/** Google's redirect lands on the profile with ?calendar=connected or ?calendarError=…: say so once. */
function useConnectOutcome() {
  useEffect(() => {
    const url = new URL(window.location.href);
    const error = url.searchParams.get("calendarError");
    if (url.searchParams.get("calendar") === "connected")
      toast.success("Google Calendar connected. Your events will appear in a minute or two.");
    else if (error) toast.error(error);
    else return;
    url.searchParams.delete("calendar");
    url.searchParams.delete("calendarError");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);
}

const connect = () => {
  window.location.href = "/api/calendar/connect";
};

export function CalendarPanel() {
  useConnectOutcome();
  const { data } = useQuery(calendarQuery);
  const sync = useOptimistic({
    mutationFn: () => call(api.calendar.sync.$post()),
    invalidate: [[...calendarQuery.queryKey]],
    success: (r) => {
      const { created, updated, removed, more } = r.result;
      const changed = created + updated + removed;
      if (!changed) return r.connection?.status === "active" ? "Google Calendar is up to date." : undefined;
      return `Sent ${changed} ${changed === 1 ? "change" : "changes"} to Google${more ? "; the rest follow shortly" : ""}.`;
    },
  });
  const disconnect = useOptimistic({
    mutationFn: (removeCalendar: boolean) =>
      call(api.calendar.$delete({ query: { removeCalendar: removeCalendar ? "1" : "0" } })),
    invalidate: [[...calendarQuery.queryKey]],
    success: (r) => r.message,
  });

  if (!data) return null;
  const conn = data.connection;
  if (!data.available && !conn) return null; // not set up on this server

  const askDisconnect = async () => {
    let removeCalendar = true;
    const ok = await confirmAction({
      title: "Disconnect Google Calendar?",
      description: "The CRM stops updating your Google calendar.",
      body: (
        <label className="flex items-start gap-2 text-[14px]">
          <input
            type="checkbox"
            defaultChecked
            className="mt-0.5 size-4 accent-[var(--color-primary)]"
            onChange={(e) => {
              removeCalendar = e.target.checked;
            }}
          />
          <span>Also delete the QuantumLoop CRM calendar and its events from Google</span>
        </label>
      ),
      confirmLabel: "Disconnect",
      danger: true,
    });
    if (ok) disconnect.mutate(removeCalendar);
  };

  const state = conn ? (STATUS[conn.status] ?? STATUS.error!) : null;
  const needsReconnect = conn?.status === "reconnect" || conn?.status === "removed";

  return (
    <Panel>
      <PanelHeader
        title="Google Calendar"
        description={
          conn
            ? "Your tasks, reminders and lead follow-ups appear in the QuantumLoop CRM calendar in Google."
            : "See your tasks, reminders and lead follow-ups in Google Calendar on your phone and computer."
        }
        actions={
          conn && !needsReconnect ? (
            <Button
              variant="secondary"
              size="sm"
              loading={sync.isPending}
              onClick={() => sync.mutate(undefined)}
            >
              <RefreshCw aria-hidden />
              Sync now
            </Button>
          ) : null
        }
      />
      <div className="flex min-w-0 flex-col gap-3 p-4 sm:flex-row sm:items-center">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full bg-panel-tint text-soft"
          aria-hidden
        >
          <CalendarCheck className="size-5" />
        </span>
        {conn ? (
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-[14px] font-semibold">
                {conn.googleEmail ?? "Google account"}
              </span>
              <Badge tone={state!.tone}>{state!.label}</Badge>
            </div>
            <p className="mt-0.5 text-[12.5px] text-soft">
              {conn.events} {conn.events === 1 ? "event" : "events"} ·{" "}
              {conn.lastSyncedAt ? `last synced ${timeAgo(conn.lastSyncedAt)}` : "first sync in progress"}
            </p>
            {conn.lastError && conn.status !== "active" && (
              <p className="mt-1 text-[12.5px] text-danger">{conn.lastError}</p>
            )}
          </div>
        ) : (
          <p className="min-w-0 flex-1 text-[13.5px] text-soft">
            The CRM adds its own calendar to your Google account and can only see that calendar, never the
            rest of your diary. Changes in the CRM reach Google within about a minute.
          </p>
        )}
        <div className="flex shrink-0 gap-2">
          {(!conn || needsReconnect) && (
            <Button onClick={connect}>{conn ? "Reconnect" : "Connect Google Calendar"}</Button>
          )}
          {conn && (
            <Button variant="ghost" size="sm" loading={disconnect.isPending} onClick={askDisconnect}>
              Disconnect
            </Button>
          )}
        </div>
      </div>
    </Panel>
  );
}
