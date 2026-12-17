import { WifiOff } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useOffline } from "@/lib/online";

/** Stays on screen for as long as nothing can be saved. */
export function OfflineNotice() {
  const offline = useOffline();
  const was = useRef(offline);
  useEffect(() => {
    if (was.current && !offline) toast.success("You're back online. Try again anything that wasn't saved.");
    was.current = offline;
  }, [offline]);
  return (
    <>
      {/* Room to scroll the last button out from under the notice. */}
      {offline && <div aria-hidden className="h-16" />}
      <div role="status" className="pointer-events-none fixed inset-x-3 bottom-3 z-40 flex justify-center">
        {offline && (
          <p className="flex items-center gap-2.5 rounded-control bg-ink px-4 py-2.5 text-[13.5px] font-semibold text-canvas shadow-pop">
            <WifiOff className="size-4 shrink-0" aria-hidden />
            No connection. Nothing can be saved until it's back.
          </p>
        )}
      </div>
    </>
  );
}
