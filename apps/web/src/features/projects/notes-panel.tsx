import { timeAgo } from "@crm/shared/time";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Lock } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Badge, Panel, PanelHeader } from "@/components/ui/display";
import { Textarea } from "@/components/ui/field";
import { ApiError, errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/utils";
import { type ProjectDetail, saveMyNotes } from "./queries";

type Saved = { body: string; revision: number; updatedAt: string | null };

/** Personal notes: explicit save, with a conflict screen when another tab saved first (SPEC 10). */
export function NotesPanel({
  projectId,
  note,
}: {
  projectId: number;
  note: NonNullable<ProjectDetail["note"]>;
}) {
  const qc = useQueryClient();
  const id = useId();
  const [base, setBase] = useState<Saved>(() => ({
    ...note,
    updatedAt: note.updatedAt ? String(note.updatedAt) : null,
  }));
  const [draft, setDraft] = useState(note.body);
  const [conflict, setConflict] = useState<Saved | null>(null);
  const normalised = draft.replace(/\r\n/g, "\n");
  const dirty = (normalised.trim() ? normalised : "") !== base.body;

  // A refetch brought a newer saved version and nothing is being edited here: show it.
  useEffect(() => {
    if (note.revision > base.revision && !dirty && !conflict) {
      setBase({ ...note, updatedAt: note.updatedAt ? String(note.updatedAt) : null });
      setDraft(note.body);
    }
  }, [note.revision]);

  // Leaving the page with unsaved notes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = useMutation({
    meta: { silent: true },
    mutationFn: () => saveMyNotes(projectId, { body: draft, revision: base.revision }),
    onSuccess: (r) => {
      const saved = {
        body: r.body,
        revision: r.revision,
        updatedAt: r.updatedAt ? String(r.updatedAt) : null,
      };
      setBase(saved);
      setDraft(r.body);
      setConflict(null);
      qc.setQueryData(["projects", "detail", projectId], (old: ProjectDetail | undefined) =>
        old ? { ...old, note: { ...saved } } : old,
      );
      toast.success(r.saved ? "Notes saved." : "No changes to save.");
    },
    onError: (err) => {
      const current =
        err instanceof ApiError && err.status === 409 ? (err.extra.current as Saved | undefined) : undefined;
      if (current)
        setConflict({ ...current, updatedAt: current.updatedAt ? String(current.updatedAt) : null });
      else toast.error(errorMessage(err));
    },
  });

  return (
    <Panel id="my-project-notes">
      <PanelHeader
        title={<label htmlFor={`${id}-notes`}>My project notes</label>}
        description={
          <span className="inline-flex items-center gap-1">
            <Lock className="size-3" aria-hidden /> Only you can see these notes.
          </span>
        }
        actions={
          dirty ? (
            <Badge tone="warning" role="status">
              <span className="size-1.5 rounded-full bg-current" aria-hidden /> Unsaved changes
            </Badge>
          ) : base.updatedAt ? (
            <span className="text-[12.5px] text-faint" role="status" title={formatDateTime(base.updatedAt)}>
              Saved {timeAgo(base.updatedAt)}
            </span>
          ) : null
        }
      />
      <form
        className="grid gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!conflict) save.mutate();
        }}
      >
        <Reveal show={!!conflict}>
          {conflict && (
            <div
              role="alert"
              className="grid gap-3 rounded-control border border-transparent bg-warning-soft p-3 text-[13.5px]"
            >
              <p className="flex items-start gap-2 font-semibold text-warning">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                Your notes changed in another tab. Compare the saved version with your draft before saving
                again.
              </p>
              <div className="grid gap-1">
                <span className="text-[12px] font-semibold text-soft">
                  Saved version{conflict.updatedAt ? ` · ${formatDateTime(conflict.updatedAt)}` : ""}
                </span>
                <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-line bg-panel p-2.5 text-ink">
                  {conflict.body || <span className="text-faint">Empty</span>}
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setBase(conflict);
                    setConflict(null);
                  }}
                >
                  Keep my draft
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setBase(conflict);
                    setDraft(conflict.body);
                    setConflict(null);
                    qc.setQueryData(["projects", "detail", projectId], (old: ProjectDetail | undefined) =>
                      old ? { ...old, note: { ...conflict } } : old,
                    );
                  }}
                >
                  Use the saved version
                </Button>
              </div>
            </div>
          )}
        </Reveal>
        <Textarea
          id={`${id}-notes`}
          rows={6}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Write a thought or add a pointer on a new line."
          aria-label={conflict ? "Your draft" : undefined}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" loading={save.isPending} disabled={!dirty || !!conflict}>
            Save notes
          </Button>
          {dirty && !conflict && (
            <Button size="sm" variant="ghost" onClick={() => setDraft(base.body)}>
              Discard changes
            </Button>
          )}
          {conflict && (
            <span className="text-[12.5px] text-soft">Choose which version to keep, then save.</span>
          )}
        </div>
      </form>
    </Panel>
  );
}
