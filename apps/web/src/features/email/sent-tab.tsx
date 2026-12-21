// What went out in the last month, what is waiting and what failed.
import { emailEvent } from "@crm/shared/email";
import { useQuery } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Panel, Skeleton, type Tone } from "@/components/ui/display";
import { Segmented } from "@/components/ui/segmented";
import { api, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { formatDateTime } from "@/lib/utils";
import { EMAIL_KEY } from "./shared";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  sent: { label: "Sent", tone: "success" },
  waiting: { label: "Waiting", tone: "warning" },
  sending: { label: "Sending", tone: "blue" },
  failed: { label: "Failed", tone: "danger" },
};
type Filter = "all" | "sent" | "waiting" | "failed";

export function SentTab() {
  const [status, setStatus] = useState<Filter>("all");
  const { data, error } = useQuery({
    queryKey: ["email", "sent", status],
    queryFn: () => call(api.email.sent.$get({ query: { status } })),
    refetchInterval: 15_000,
  });
  const retry = useOptimistic({
    mutationFn: (id: number) => call(api.email.sent[":id"].retry.$post({ param: { id: String(id) } })),
    invalidate: [EMAIL_KEY],
    success: (r) => r.message,
  });
  return (
    <div className="grid gap-3">
      <div>
        <Segmented
          label="Which emails"
          value={status}
          onChange={setStatus}
          options={[
            { value: "all", label: "All" },
            { value: "sent", label: "Sent", count: data?.totals.sent },
            { value: "waiting", label: "Waiting", count: data?.totals.waiting },
            { value: "failed", label: "Failed", count: data?.totals.failed },
          ]}
        />
      </div>
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        {!data && !error && <Skeleton className="m-4 h-24" />}
        {data?.rows.length === 0 && (
          <EmptyState title="No emails here">They are kept for 30 days.</EmptyState>
        )}
        <ul>
          {data?.rows.map((r) => {
            const state = STATUS[r.status] ?? STATUS.waiting!;
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="truncate text-[14px] font-semibold">
                    {r.subject ?? emailEvent(r.kind)?.label ?? "Email"}
                  </p>
                  <p className="break-words text-[12.5px] text-soft">
                    {r.kind === "test" ? "Test" : (emailEvent(r.kind)?.label ?? r.kind)} ·{" "}
                    {[r.name, r.to].filter(Boolean).join(", ")} · {formatDateTime(r.sentAt ?? r.createdAt)}
                  </p>
                  {r.lastError && r.status !== "sent" && (
                    <p className="break-words text-[12.5px] text-danger">
                      {r.lastError}
                      {r.status === "waiting" && ` Next try ${formatDateTime(r.nextAt)}.`}
                    </p>
                  )}
                </div>
                <Badge tone={state.tone}>{state.label}</Badge>
                {r.status === "failed" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={retry.isPending}
                    onClick={() => retry.mutate(r.id)}
                  >
                    <RotateCcw /> Try again
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
