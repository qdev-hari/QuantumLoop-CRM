// Messages from the people who run the platform, in a band at the top of every page. Hidden one by one,
// on this device; a new message shows again.
import { useQuery } from "@tanstack/react-query";
import { Megaphone, TriangleAlert, X } from "lucide-react";
import { useState } from "react";
import { api, call } from "@/lib/api";
import { cn } from "@/lib/utils";

const HIDDEN = "announcements-hidden";
const readHidden = (): number[] => {
  try {
    return JSON.parse(localStorage.getItem(HIDDEN) ?? "[]");
  } catch {
    return [];
  }
};

export function Announcements() {
  const { data } = useQuery({
    queryKey: ["announcements"],
    queryFn: () => call(api.announcements.$get()),
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
  });
  const [hidden, setHidden] = useState(readHidden);
  const shown = (data?.announcements ?? []).filter((a) => !hidden.includes(a.id));
  if (!shown.length) return null;
  const hide = (id: number) => {
    // Only the ones still running are kept, so the list stays short.
    const next = [...hidden.filter((h) => data?.announcements.some((a) => a.id === h)), id];
    setHidden(next);
    try {
      localStorage.setItem(HIDDEN, JSON.stringify(next));
    } catch {
      // hidden until the page is closed
    }
  };
  return (
    <div className="mb-4 grid gap-2">
      {shown.map((a) => {
        const warn = a.tone === "warning";
        const Icon = warn ? TriangleAlert : Megaphone;
        return (
          <div
            key={a.id}
            role="status"
            className={cn(
              "flex items-start gap-3 rounded-control px-3.5 py-2.5 text-[13.5px]",
              warn ? "bg-warning-soft text-warning" : "bg-accent-soft text-accent",
            )}
          >
            <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{a.title}</p>
              {a.body && <p className="whitespace-pre-line text-ink">{a.body}</p>}
            </div>
            <button
              type="button"
              onClick={() => hide(a.id)}
              aria-label="Hide this message"
              className="grid size-7 shrink-0 place-items-center rounded-control hover:bg-white/40 dark:hover:bg-white/10"
            >
              <X className="size-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
