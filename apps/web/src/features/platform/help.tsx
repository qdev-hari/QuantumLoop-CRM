// Help requests from companies' managers, and the conversation about each.
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CheckCheck, RotateCcw, Send } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Badge, Panel, Skeleton, type Tone } from "@/components/ui/display";
import { Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { helpOneQuery, helpQuery, PLATFORM, platform } from "./api";
import { when } from "./bits";

type Status = "open" | "answered" | "closed";
export const HELP_STATUS: Record<Status, { label: string; tone: Tone }> = {
  open: { label: "Waiting for support", tone: "warning" },
  answered: { label: "Answered", tone: "blue" },
  closed: { label: "Closed", tone: "neutral" },
};

export function HelpList() {
  const [show, setShow] = useState<Status | "all">("open");
  const { data, error } = useQuery(helpQuery(show === "all" ? undefined : show));
  return (
    <>
      <PageHeader
        title="Help requests"
        subtitle="From companies' managers, sent from Help inside their CRM. They get a notification when you answer."
        actions={
          <Segmented
            label="Which requests"
            value={show}
            onChange={setShow}
            options={[
              { value: "open", label: "Waiting", count: data?.open },
              { value: "answered", label: "Answered" },
              { value: "closed", label: "Closed" },
              { value: "all", label: "All" },
            ]}
          />
        }
      />
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        {!data && !error && (
          <div className="p-4">
            <Skeleton />
          </div>
        )}
        {data && !data.requests.length && <p className="px-4 py-6 text-center text-soft">None.</p>}
        <ul className="divide-y divide-line">
          {data?.requests.map((r) => (
            <li key={r.id}>
              <a
                href={`#help/${r.id}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5 no-underline hover:bg-panel-tint"
              >
                <span className="min-w-0 flex-1 basis-64">
                  <span className="block truncate font-semibold text-ink">{r.subject}</span>
                  <span className="block text-[12.5px] text-soft">
                    {r.tenantName} · {r.userName} · {when(r.updatedAt)}
                  </span>
                </span>
                <Badge tone={HELP_STATUS[r.status].tone}>{HELP_STATUS[r.status].label}</Badge>
              </a>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}

export function HelpThread({ id }: { id: number }) {
  const { data, error } = useQuery(helpOneQuery(id));
  const [reply, setReply] = useState("");
  const send = useOptimistic({
    mutationFn: () =>
      call(platform.help[":id"].reply.$post({ param: { id: String(id) }, json: { body: reply } })),
    invalidate: PLATFORM,
    success: (r) => r.message,
    onSuccess: () => setReply(""),
  });
  const status = useOptimistic({
    mutationFn: (next: "open" | "closed") =>
      call(platform.help[":id"].status.$post({ param: { id: String(id) }, json: { status: next } })),
    invalidate: PLATFORM,
    success: (r) => r.message,
  });
  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!data) return <Skeleton />;
  const r = data.request;
  return (
    <>
      <a href="#help" className="mb-2 inline-flex items-center gap-1 text-[13px] text-link">
        <ArrowLeft className="size-3.5" aria-hidden /> Help requests
      </a>
      <PageHeader
        title={r.subject}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={HELP_STATUS[r.status].tone}>{HELP_STATUS[r.status].label}</Badge>
            <a href={`#company/${r.tenantId}`}>{r.tenantName}</a> · {r.userName}
          </span>
        }
        actions={
          r.status === "closed" ? (
            <Button variant="secondary" onClick={() => status.mutate("open")}>
              <RotateCcw /> Open again
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => status.mutate("closed")}>
              <CheckCheck /> Close
            </Button>
          )
        }
      />
      <Conversation messages={data.messages} mine="support" />
      <Panel className="mt-4 p-4">
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (reply.trim()) send.mutate(undefined);
          }}
        >
          <Textarea
            aria-label="Reply"
            rows={4}
            maxLength={5000}
            placeholder={`Reply to ${r.userName}`}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" loading={send.isPending} disabled={!reply.trim()}>
              <Send /> Send reply
            </Button>
          </div>
        </form>
      </Panel>
    </>
  );
}

/** The messages of one request, each side on its own side. Used here and inside the CRM. */
export function Conversation({
  messages,
  mine,
}: {
  messages: Array<{ id: number; fromSupport: boolean; authorName: string; body: string; createdAt: string }>;
  mine: "support" | "company";
}) {
  return (
    <ul className="grid gap-3">
      {messages.map((m) => {
        const own = m.fromSupport === (mine === "support");
        return (
          <li key={m.id} className={cn("flex", own && "justify-end")}>
            <div
              className={cn(
                "max-w-[min(42rem,90%)] rounded-panel border px-4 py-3",
                own ? "border-transparent bg-accent-soft" : "border-line bg-panel",
              )}
            >
              <p className="text-[12.5px] font-semibold text-soft">
                {m.fromSupport ? `${m.authorName}, support` : m.authorName} · {when(m.createdAt)}
              </p>
              <p className="mt-1 whitespace-pre-line break-words text-[14px]">{m.body}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
