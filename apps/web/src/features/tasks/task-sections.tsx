// Sections of the task panel: activity and comments, links, attachments and time tracking
// (templates/task_detail.html). Every change is optimistic; failures roll back with a toast.
import { groupFeed, linkifyParts } from "@crm/api/src/modules/tasks/logic";
import { clockLabel, durationLabel, parseDuration, shortDate, todayIst } from "@crm/shared/time";
import { Download, ExternalLink, Link2, Paperclip, Play, Square, Trash2, UploadCloud, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Avatar } from "@/components/ui/display";
import { Input, Textarea } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import {
  type TaskDetail,
  useAddLink,
  useAddTime,
  useComment,
  useRemoveFile,
  useRemoveLink,
  useRemoveTime,
  useTimer,
  useUploadFiles,
} from "./api";

export function SectionTitle({ children, count }: { children: React.ReactNode; count?: React.ReactNode }) {
  return (
    <h3 className="mb-2 flex items-center gap-2 text-[13px] font-bold text-soft">
      {children}
      {count !== undefined && (
        <span className="tabular rounded-full bg-panel-tint px-2 text-[11.5px] text-faint">{count}</span>
      )}
    </h3>
  );
}

// ---- activity ----

export function Linkified({ text }: { text: string }) {
  return (
    <>
      {linkifyParts(text).map((part, i) =>
        typeof part === "string" ? (
          <span key={i}>{part}</span>
        ) : (
          <a
            key={i}
            href={part.href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-link underline-offset-2 hover:underline"
          >
            {part.text}
          </a>
        ),
      )}
    </>
  );
}

export function ActivityFeed({ detail }: { detail: TaskDetail }) {
  const days = groupFeed(detail.events);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [detail.events.length]);
  return (
    <div className="grid gap-3">
      {days.map((d) => (
        <div key={d.label} className="grid gap-2">
          <div className="sticky top-0 z-[1] flex items-center gap-2 bg-raised py-1 text-[11.5px] font-bold uppercase tracking-wide text-faint">
            <span className="h-px flex-1 bg-line" />
            {d.label}
            <span className="h-px flex-1 bg-line" />
          </div>
          <AnimatedList as="div" className="grid gap-2">
            {d.events.map((e) =>
              e.kind === "comment" ? (
                <ListItem as="div" key={e.id} className="flex min-w-0 gap-2.5">
                  <Avatar name={e.userName ?? "Former user"} id={e.userId} size="sm" />
                  <div className="min-w-0 flex-1 rounded-lg bg-panel-tint px-3 py-2">
                    <p className="flex items-baseline gap-2 text-[12.5px]">
                      <strong>{e.userName ?? "Former user"}</strong>
                      <time className="text-faint">{e.time}</time>
                    </p>
                    <p className="whitespace-pre-wrap break-words text-[13.5px]">
                      <Linkified text={e.shown} />
                    </p>
                  </div>
                </ListItem>
              ) : (
                <ListItem
                  as="div"
                  key={e.id}
                  className="flex min-w-0 items-baseline gap-2 text-[12.5px] text-soft"
                >
                  <span className="min-w-0 flex-1 break-words">
                    <strong className="text-ink">{e.userName ?? "Former user"}</strong> {e.shown}
                  </span>
                  <time className="shrink-0 text-faint">{e.time}</time>
                </ListItem>
              ),
            )}
          </AnimatedList>
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}

export function CommentBox({ taskId }: { taskId: number }) {
  const [body, setBody] = useState("");
  const comment = useComment(taskId);
  const send = () => {
    const text = body.trim();
    if (!text) return;
    setBody("");
    comment.mutate(text, { onError: () => setBody(text) });
  };
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={2}
        maxLength={5000}
        placeholder="Write a comment"
        aria-label="Write a comment"
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            send();
          }
        }}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] text-faint">Ctrl + Enter to send</span>
        <Button type="submit" size="sm" disabled={!body.trim()}>
          Comment
        </Button>
      </div>
    </form>
  );
}

// ---- links ----

export function LinksSection({ detail }: { detail: TaskDetail }) {
  const [url, setUrl] = useState("");
  const add = useAddLink(detail.task.id);
  const remove = useRemoveLink(detail.task.id);
  return (
    <section aria-label="Links">
      <SectionTitle count={detail.links.length}>Links</SectionTitle>
      {detail.links.length > 0 && (
        <AnimatedList className="mb-2 grid gap-1">
          {detail.links.map((l) => (
            <ListItem
              key={l.id}
              className="flex min-w-0 items-center gap-2 rounded-md border border-line px-2.5 py-1.5"
            >
              <Link2 className="size-4 shrink-0 text-faint" aria-hidden />
              <a
                href={l.url}
                target="_blank"
                rel="noopener noreferrer"
                className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-link hover:underline"
              >
                {l.label}
              </a>
              <ExternalLink className="size-3.5 shrink-0 text-faint" aria-hidden />
              <button
                type="button"
                onClick={() => remove.mutate(l.id)}
                className="grid size-8 shrink-0 place-items-center rounded text-faint hover:bg-danger-soft hover:text-danger"
                aria-label={`Remove link ${l.label}`}
              >
                <X className="size-4" />
              </button>
            </ListItem>
          ))}
        </AnimatedList>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!url.trim()) return;
          add.mutate(url, { onSuccess: () => setUrl("") });
        }}
      >
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={2000}
          placeholder="Paste a link and press Enter"
          aria-label="Add a link"
        />
        <Button type="submit" variant="secondary" loading={add.isPending}>
          Add link
        </Button>
      </form>
    </section>
  );
}

// ---- attachments ----

const ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,.pdf,.xls,.xlsx,.csv,.ppt,.pptx,.doc,.docx,.txt";

export function useFileUpload(taskId: number) {
  const up = useUploadFiles(taskId);
  return {
    pending: up.isPending,
    send(files: File[] | FileList | null | undefined) {
      const list = Array.from(files ?? []);
      if (!list.length || up.isPending) return;
      const id = toast.loading(`Uploading ${list.length} file${list.length === 1 ? "" : "s"}…`);
      up.mutate(list, {
        onSuccess: (r) => {
          toast.dismiss(id);
          if (r.saved) toast.success(`${r.saved} file${r.saved === 1 ? "" : "s"} attached.`);
          for (const p of r.problems) toast.error(p);
        },
        onError: () => toast.dismiss(id),
      });
    },
  };
}

export function FilesSection({
  detail,
  onPick,
}: {
  detail: TaskDetail;
  onPick: (files: FileList | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const remove = useRemoveFile(detail.task.id);
  return (
    <section aria-label="Attachments">
      <div className="mb-2 flex items-center justify-between gap-2">
        <SectionTitle count={detail.files.length}>Attachments</SectionTitle>
        <Button variant="secondary" size="sm" onClick={() => input.current?.click()}>
          <Paperclip /> Attach files
        </Button>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            onPick(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {detail.files.length === 0 ? (
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed border-line-strong px-4 py-5 text-center text-soft hover:border-accent hover:text-ink"
        >
          <UploadCloud className="size-6" aria-hidden />
          <span className="text-[13.5px] font-semibold">
            Drop files here, or paste an image into the description
          </span>
          <span className="text-[12px] text-faint">
            Images, PDF, Excel, PowerPoint, Word and text files, up to 10 MB each.
          </span>
        </button>
      ) : (
        <AnimatedList className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
          {detail.files.map((f) => {
            const href = `/api/tasks/files/${f.id}`;
            const opensInline = f.isImage || f.kind === "PDF";
            return (
              <ListItem
                key={f.id}
                className="flex min-w-0 items-center gap-2.5 rounded-lg border border-line p-2"
              >
                <a
                  href={opensInline ? href : `${href}?download`}
                  target={opensInline ? "_blank" : undefined}
                  rel="noopener"
                  className="flex min-w-0 flex-1 items-center gap-2.5"
                >
                  {f.isImage ? (
                    <img src={href} alt="" loading="lazy" className="size-10 shrink-0 rounded object-cover" />
                  ) : (
                    <span className="grid size-10 shrink-0 place-items-center rounded bg-panel-tint text-[10.5px] font-bold text-soft">
                      {f.extension}
                    </span>
                  )}
                  <span className="min-w-0">
                    <strong className="block truncate text-[13px]">{f.name}</strong>
                    <small className="block truncate text-[12px] text-faint">
                      {f.kind} · {fileSize(f.size)} · {f.by}
                    </small>
                  </span>
                </a>
                <a
                  href={`${href}?download`}
                  className="grid size-8 shrink-0 place-items-center rounded text-faint hover:bg-panel-tint hover:text-ink"
                  aria-label={`Download ${f.name}`}
                >
                  <Download className="size-4" />
                </a>
                {f.canRemove && (
                  <button
                    type="button"
                    className="grid size-8 shrink-0 place-items-center rounded text-faint hover:bg-danger-soft hover:text-danger"
                    aria-label={`Remove ${f.name}`}
                    onClick={async () => {
                      if (
                        await confirmAction({
                          title: `Remove ${f.name}?`,
                          description: "The file is deleted from the task.",
                          confirmLabel: "Remove",
                          danger: true,
                        })
                      )
                        remove.mutate(f.id);
                    }}
                  >
                    <Trash2 className="size-4" />
                  </button>
                )}
              </ListItem>
            );
          })}
        </AnimatedList>
      )}
    </section>
  );
}

function fileSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

// ---- time ----

function useTick(active: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

/** Start/Stop with a live clock, beside the estimate. */
export function TimerControl({ detail }: { detail: TaskDetail }) {
  const { start, stop } = useTimer();
  const running = detail.time.running;
  const now = useTick(!!running);
  const total = detail.time.totalSeconds;
  const estimate = detail.task.estimateMinutes;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {running ? (
        <Button variant="accent" size="sm" onClick={() => stop.mutate()} aria-label="Stop timer">
          <Square className="fill-current" />
          <span className="tabular">{clockLabel((now - new Date(running.startedAt).getTime()) / 1000)}</span>
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => start.mutate({ id: detail.task.id, title: detail.task.title })}
          title={
            detail.time.elsewhere
              ? `Starting here stops your timer on ${detail.time.elsewhere.title}`
              : undefined
          }
        >
          <Play className="fill-current" /> Start
        </Button>
      )}
      {total > 0 && (
        <span
          className={cn(
            "text-[12.5px] text-soft",
            estimate && total > estimate * 60 && "font-bold text-danger",
          )}
        >
          {durationLabel(total)} logged{estimate ? ` of ${durationLabel(estimate * 60)}` : ""}
        </span>
      )}
      {detail.time.elsewhere && !running && (
        <span className="text-[12px] text-faint">
          Your timer is running on {detail.time.elsewhere.title}.
        </span>
      )}
    </div>
  );
}

export function TimeSection({ detail }: { detail: TaskDetail }) {
  const today = todayIst();
  const [duration, setDuration] = useState("");
  const [day, setDay] = useState(today);
  const add = useAddTime(detail.task.id);
  const remove = useRemoveTime(detail.task.id);
  const live = detail.time.entries.some((e) => e.live);
  const now = useTick(live);
  const invalid = !!duration.trim() && parseDuration(duration) === null;
  return (
    <section aria-label="Time tracked">
      <SectionTitle
        count={
          detail.time.totalSeconds
            ? durationLabel(detail.time.totalSeconds)
            : live
              ? "Timer running"
              : "None yet"
        }
      >
        Time tracked
      </SectionTitle>
      <form
        className="mb-2 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!duration.trim() || invalid) return;
          add.mutate({ duration, day }, { onSuccess: () => setDuration("") });
        }}
      >
        <Input
          value={duration}
          onChange={(e) => setDuration(e.target.value)}
          placeholder="Add time by hand, e.g. 1h 30m"
          aria-label="Time worked, like 1h 30m"
          aria-invalid={invalid || undefined}
          autoComplete="off"
          className="min-w-0 flex-1 basis-44"
        />
        <Input
          type="date"
          value={day}
          max={today}
          onChange={(e) => setDay(e.target.value)}
          aria-label="Day worked"
          className="w-40"
        />
        <Button
          type="submit"
          variant="secondary"
          loading={add.isPending}
          disabled={!duration.trim() || invalid}
        >
          Add time
        </Button>
      </form>
      {invalid && (
        <p className="mb-2 text-[12.5px] font-semibold text-danger">Enter it like 1h 30m, 90m or 1.5.</p>
      )}
      <AnimatedList className="grid gap-1">
        {detail.time.entries.map((e) => (
          <ListItem key={e.id} className="flex min-w-0 items-center gap-2.5 rounded-md px-1 py-1">
            <Avatar name={e.user} id={e.userId} size="xs" />
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{e.user}</span>
            <span className="text-[12.5px] text-faint">{shortDate(e.day)}</span>
            {e.live ? (
              <span className="tabular text-[12.5px] font-bold text-success">
                {clockLabel((now - new Date(e.startedAt).getTime()) / 1000)}
              </span>
            ) : (
              <span className="tabular w-14 text-right text-[12.5px] font-bold">
                {durationLabel(e.seconds)}
              </span>
            )}
            {e.canRemove ? (
              <button
                type="button"
                className="grid size-8 shrink-0 place-items-center rounded text-faint hover:bg-danger-soft hover:text-danger"
                aria-label={`Remove ${durationLabel(e.seconds)} tracked by ${e.user} on ${shortDate(e.day)}`}
                onClick={async () => {
                  if (
                    await confirmAction({
                      title: `Remove this ${durationLabel(e.seconds)} time entry?`,
                      confirmLabel: "Remove",
                      danger: true,
                    })
                  )
                    remove.mutate(e.id);
                }}
              >
                <X className="size-4" />
              </button>
            ) : (
              <span className="w-8 shrink-0" aria-hidden />
            )}
          </ListItem>
        ))}
      </AnimatedList>
    </section>
  );
}
