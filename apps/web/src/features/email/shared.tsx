// What the tabs of Email notifications share: the query, the preview, placeholder buttons and the save bar.
import { type EmailDesign, type EmailTemplate, type EmailValues, renderEmail } from "@crm/shared/email";
import { useQuery } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { api, call } from "@/lib/api";
import { cn } from "@/lib/utils";
import { htmlFromEml } from "./eml";

export const EMAIL_KEY = ["email"];
export const emailQuery = { queryKey: ["email", "setup"], queryFn: () => call(api.email.$get()) };
export type EmailSetup = Awaited<ReturnType<typeof emailQuery.queryFn>>;

/** The logo as data: the preview's frame belongs to nobody, and some browsers give it no files of ours. */
function useLogo(url: string | null) {
  const { data } = useQuery({
    queryKey: ["email-logo", url],
    enabled: !!url,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const blob = await (await fetch(url!)).blob();
      return new Promise<string>((done, failed) => {
        const reader = new FileReader();
        reader.onload = () => done(reader.result as string);
        reader.onerror = () => failed(reader.error);
        reader.readAsDataURL(blob);
      });
    },
  });
  return url ? (data ?? new URL(url, window.location.origin).href) : null;
}

/** Ask before leaving a page, or a tab of it, with changes that were not saved. */
export function useUnsaved(dirty: boolean) {
  useBlocker({
    shouldBlockFn: async () => {
      if (!dirty) return false;
      return !(await confirmAction({
        title: "Leave without saving?",
        description: "Your changes to this will be lost.",
        confirmLabel: "Leave",
        danger: true,
      }));
    },
    enableBeforeUnload: dirty,
  });
}

/**
 * The email as it will be sent, drawn by the same code as the server. The frame runs no scripts and can
 * reach nothing of the app, whatever HTML was pasted.
 */
export function EmailPreview({
  template,
  design,
  values,
  logo,
  className,
}: {
  template: EmailTemplate;
  design: EmailDesign;
  values: EmailValues;
  logo: string | null;
  className?: string;
}) {
  const [size, setSize] = useState<"computer" | "phone">("computer");
  const picture = useLogo(logo);
  const mail = useMemo(() => {
    try {
      return renderEmail({ template, design, values, logo: picture });
    } catch {
      return null; // half-typed
    }
  }, [template, design, values, picture]);
  return (
    <Panel className={cn("overflow-hidden", className)}>
      <PanelHeader
        title="Preview"
        description="With example details. This is what people get."
        actions={
          <Segmented
            size="sm"
            label="Preview size"
            value={size}
            onChange={setSize}
            options={[
              { value: "computer", label: "Computer" },
              { value: "phone", label: "Phone" },
            ]}
          />
        }
      />
      {mail ? (
        <>
          <p className="break-words px-4 pb-3 text-[13.5px]">
            <span className="text-soft">Subject: </span>
            <b>{mail.subject}</b>
          </p>
          <div className="bg-panel-tint p-3">
            <iframe
              title="Email preview"
              sandbox=""
              srcDoc={mail.html}
              className={cn(
                "mx-auto block h-[640px] rounded-control bg-white",
                size === "phone" ? "w-[375px] max-w-full" : "w-full",
              )}
            />
          </div>
        </>
      ) : (
        <p className="px-4 pb-6 text-soft">Finish the colours to see it.</p>
      )}
    </Panel>
  );
}

type Box = HTMLInputElement | HTMLTextAreaElement;
/** Buttons that write a placeholder where the cursor last was, or at the end of the first box. */
export function usePlaces(
  read: (field: string) => string,
  write: (field: string, text: string) => void,
  first: string,
) {
  const last = useRef<{ field: string; box: Box } | null>(null);
  return {
    /** For each box that takes placeholders. */
    track: (field: string) => ({
      onFocus: (e: React.FocusEvent<Box>) => {
        last.current = { field, box: e.currentTarget };
      },
    }),
    insert(key: string) {
      const token = `{{${key}}}`;
      const at = last.current;
      if (!at?.box.isConnected) return write(first, read(first) + token);
      const { box, field } = at;
      const start = box.selectionStart ?? box.value.length;
      write(field, box.value.slice(0, start) + token + box.value.slice(box.selectionEnd ?? start));
      requestAnimationFrame(() => {
        box.focus();
        box.setSelectionRange(start + token.length, start + token.length);
      });
    },
  };
}

export function PlaceButtons({
  places,
  onPick,
}: {
  places: ReadonlyArray<{ key: string; label: string }>;
  onPick: (key: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {places.map((p) => (
        <button
          key={p.key}
          type="button"
          title={`{{${p.key}}}`}
          // The box keeps its cursor.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(p.key)}
          className="min-h-7 rounded-full bg-accent-soft px-2.5 py-0.5 text-[12.5px] font-semibold text-accent transition-colors hover:bg-accent hover:text-accent-ink max-nav:min-h-9"
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

/** A box for HTML, with a way to take it from a file or a saved email. */
export function HtmlBox({
  value,
  onChange,
  starter,
  error,
  track,
}: {
  value: string;
  onChange: (html: string) => void;
  /** The default design, to start from. */
  starter: () => string;
  error?: string;
  track?: { onFocus: (e: React.FocusEvent<Box>) => void };
}) {
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const replace = async (html: string) => {
    if (
      value.trim() &&
      !(await confirmAction({
        title: "Replace your HTML?",
        description: "What is in the box now will be lost.",
        confirmLabel: "Replace",
        danger: true,
      }))
    )
      return;
    setProblem("");
    onChange(html);
  };
  const read = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    const html = /\.eml$/i.test(f.name) ? htmlFromEml(text) : text;
    if (html?.trim()) await replace(html);
    else setProblem("There is no HTML in that file.");
  };
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => replace(starter())}>
          Start from the default design
        </Button>
        <Button variant="secondary" size="sm" onClick={() => file.current?.click()}>
          Open an .html or .eml file
        </Button>
        <input
          ref={file}
          type="file"
          accept=".html,.htm,.eml"
          className="hidden"
          onChange={(e) => {
            void read(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </div>
      <Textarea
        aria-label="HTML"
        aria-invalid={error ? true : undefined}
        rows={16}
        spellCheck={false}
        wrap="off"
        placeholder="Paste your HTML here"
        className="font-mono text-[12.5px]"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...track}
      />
      {(error || problem) && (
        <p className="text-[12.5px] font-semibold text-danger" role="alert">
          {error || problem}
        </p>
      )}
    </div>
  );
}

export function SaveBar({
  dirty,
  busy,
  onDiscard,
  onSave,
  label,
}: {
  dirty: boolean;
  busy: boolean;
  onDiscard: () => void;
  onSave: () => void;
  label: string;
}) {
  if (!dirty) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-raised px-4 py-3 pb-safe shadow-pop">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-end gap-2">
        <p className="min-w-0 flex-1 text-right text-[13.5px] text-soft">Changes are not saved yet.</p>
        <Button variant="secondary" onClick={onDiscard} disabled={busy}>
          Discard
        </Button>
        <Button loading={busy} onClick={onSave}>
          {label}
        </Button>
      </div>
    </div>
  );
}
