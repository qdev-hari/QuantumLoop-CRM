import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { GOOGLE_CHANNEL, type GoogleResult } from "@/lib/google";

// Where the small Google window ends. It tells the window that opened it what happened and closes.
export const Route = createFileRoute("/google-done")({
  validateSearch: z.object({
    calendar: z.string().optional().catch(undefined),
    calendarError: z.string().optional().catch(undefined),
  }),
  component: GoogleDone,
});

function GoogleDone() {
  const { calendar, calendarError } = Route.useSearch();
  const ok = Boolean(calendar) && !calendarError;
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const result: GoogleResult = ok
      ? { ok: true }
      : { ok: false, error: calendarError || "Google was not given permission." };
    const channel = new BroadcastChannel(GOOGLE_CHANNEL);
    channel.postMessage(result);
    channel.close();
    window.close();
    // Still here: this was not opened as a pop-up, or the browser kept it open.
    const t = window.setTimeout(() => setStuck(true), 600);
    return () => window.clearTimeout(t);
  }, [ok, calendarError]);
  return (
    <main className="grid min-h-dvh place-items-center bg-canvas p-6 text-center text-ink">
      <div className="max-w-sm">
        <h1 className="text-[18px] font-bold">{ok ? "Google is connected" : "Google was not connected"}</h1>
        <p className="mt-2 text-[14px] text-soft">
          {ok ? "You can go back to the CRM." : calendarError || "Nothing was changed."}
        </p>
        {stuck && (
          <p className="mt-4 text-[13.5px] text-soft">
            You can close this window, or{" "}
            <a className="font-semibold text-link" href="/">
              open the CRM
            </a>
            .
          </p>
        )}
      </div>
    </main>
  );
}
