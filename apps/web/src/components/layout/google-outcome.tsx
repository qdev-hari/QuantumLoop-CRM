import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";

/**
 * A whole-page visit to Google comes back with ?calendar=… or ?calendarError=…, to the profile or
 * to wherever a blocked pop-up was started from: say what happened once, and tidy the address.
 */
export function GoogleOutcome() {
  const qc = useQueryClient();
  useEffect(() => {
    const url = new URL(window.location.href);
    const outcome = url.searchParams.get("calendar");
    const error = url.searchParams.get("calendarError");
    if (outcome === "connected")
      toast.success("Google Calendar connected. Your events will appear in a minute or two.");
    else if (outcome === "meetings")
      toast.success("Google now lets the CRM start meetings. Start yours again.");
    else if (error) toast.error(error);
    else return;
    qc.invalidateQueries({ queryKey: ["calendar"] });
    url.searchParams.delete("calendar");
    url.searchParams.delete("calendarError");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);
  return null;
}
