// Help: a manager asks the people who run the platform, and reads their answers here.
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, CheckCheck, Plus, Send } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel, Skeleton, type Tone } from "@/components/ui/display";
import { Field, Input, Textarea } from "@/components/ui/field";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { formatDateTime } from "@/lib/utils";

const KEYS = [["help"], ["notifications"]];
const listQuery = { queryKey: ["help"], queryFn: () => call(api.help.$get()) };
const oneQuery = (id: number) => ({
  queryKey: ["help", id],
  queryFn: () => call(api.help[":id"].$get({ param: { id: String(id) } })),
});

const STATUS: Record<"open" | "answered" | "closed", { label: string; tone: Tone }> = {
  open: { label: "Waiting for support", tone: "warning" },
  answered: { label: "Support answered", tone: "blue" },
  closed: { label: "Closed", tone: "neutral" },
};

export function HelpPage({ id }: { id?: number }) {
  return id ? <Thread id={id} /> : <List />;
}

function List() {
  const { data, error } = useQuery(listQuery);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <PageHeader
        title="Help and support"
        subtitle="Ask the people who run this CRM. You get a notification when they answer. Only your company's managers see these."
        actions={
          <Button onClick={() => setAsking(true)}>
            <Plus /> Ask for help
          </Button>
        }
      />
      <Panel className="overflow-hidden">
        {error && <p className="px-4 py-6 text-center text-danger">{errorMessage(error)}</p>}
        {!data && !error && (
          <div className="p-4">
            <Skeleton />
          </div>
        )}
        {data && !data.requests.length && (
          <p className="px-4 py-8 text-center text-soft">
            Nothing asked yet. Use Ask for help when something is wrong or unclear.
          </p>
        )}
        <ul className="divide-y divide-line">
          {data?.requests.map((r) => (
            <li key={r.id}>
              <Link
                to="/help"
                search={{ id: r.id }}
                className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-3 no-underline hover:bg-panel-tint"
              >
                <span className="min-w-0 flex-1 basis-64">
                  <span className="block truncate font-semibold text-ink">{r.subject}</span>
                  <span className="block text-[12.5px] text-soft">
                    {r.userName} · {formatDateTime(r.updatedAt)}
                  </span>
                </span>
                <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
      {asking && <AskDialog onClose={() => setAsking(false)} />}
    </>
  );
}

function AskDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const send = useOptimistic({
    mutationFn: () => call(api.help.$post({ json: { subject, body } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: (r) => {
      onClose();
      navigate({ to: "/help", search: { id: r.request.id } });
    },
    silent: true,
  });
  const fields = send.error instanceof ApiError ? (send.error.fields ?? {}) : {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Ask for help"
        description="Say what you did, what you expected and what happened."
        size="md"
      >
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate(undefined);
          }}
        >
          <Field label="About" error={fields.subject} required>
            {(p) => (
              <Input
                {...p}
                value={subject}
                maxLength={150}
                onChange={(e) => setSubject(e.target.value)}
                autoFocus
              />
            )}
          </Field>
          <Field
            label="What happened"
            hint="Leave out borrowers' and customers' personal details: support doesn't need them."
            error={fields.body}
            required
          >
            {(p) => (
              <Textarea
                {...p}
                rows={6}
                value={body}
                maxLength={5000}
                onChange={(e) => setBody(e.target.value)}
              />
            )}
          </Field>
          {send.isError && !Object.keys(fields).length && (
            <p className="text-[13px] font-semibold text-danger">{errorMessage(send.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={send.isPending}>
              <Send /> Send
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Thread({ id }: { id: number }) {
  const { data, error } = useQuery(oneQuery(id));
  const [reply, setReply] = useState("");
  const send = useOptimistic({
    mutationFn: () => call(api.help[":id"].reply.$post({ param: { id: String(id) }, json: { body: reply } })),
    invalidate: KEYS,
    success: (r) => r.message,
    onSuccess: () => setReply(""),
  });
  const close = useOptimistic({
    mutationFn: () => call(api.help[":id"].close.$post({ param: { id: String(id) } })),
    invalidate: KEYS,
    success: (r) => r.message,
  });
  if (error) return <p className="py-10 text-center text-danger">{errorMessage(error)}</p>;
  if (!data) return <Skeleton />;
  const r = data.request;
  return (
    <>
      <Link to="/help" className="mb-2 inline-flex items-center gap-1 text-[13px] text-link">
        <ArrowLeft className="size-3.5" aria-hidden /> Help and support
      </Link>
      <PageHeader
        title={r.subject}
        subtitle={<Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>}
        actions={
          r.status !== "closed" && (
            <Button variant="secondary" onClick={() => close.mutate(undefined)}>
              <CheckCheck /> It's solved
            </Button>
          )
        }
      />
      <ul className="grid gap-3">
        {data.messages.map((m) => (
          <li key={m.id} className={m.fromSupport ? "flex" : "flex justify-end"}>
            <div
              className={
                m.fromSupport
                  ? "max-w-[min(42rem,90%)] rounded-panel border border-line bg-panel px-4 py-3"
                  : "max-w-[min(42rem,90%)] rounded-panel bg-accent-soft px-4 py-3"
              }
            >
              <p className="text-[12.5px] font-semibold text-soft">
                {m.fromSupport ? `${m.authorName}, support` : m.authorName} · {formatDateTime(m.createdAt)}
              </p>
              <p className="mt-1 whitespace-pre-line break-words text-[14px]">{m.body}</p>
            </div>
          </li>
        ))}
      </ul>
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
            rows={3}
            maxLength={5000}
            placeholder={r.status === "closed" ? "Write to open it again" : "Write more"}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" loading={send.isPending} disabled={!reply.trim()}>
              <Send /> Send
            </Button>
          </div>
        </form>
      </Panel>
    </>
  );
}
