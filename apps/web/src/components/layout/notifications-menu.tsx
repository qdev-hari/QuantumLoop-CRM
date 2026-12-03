import { timeAgo } from "@crm/shared/time";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BellOff, CheckCheck } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/menu";
import { api, call } from "@/lib/api";
import { cn } from "@/lib/utils";

export function NotificationsMenu({ children, count }: { children: React.ReactNode; count: number }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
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
          {count > 0 && (
            <Button size="sm" variant="ghost" onClick={readAll}>
              <CheckCheck /> Mark all read
            </Button>
          )}
        </div>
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
                else if (n.renewalId) navigate({ to: "/renewals/$id", params: { id: String(n.renewalId) } });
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
