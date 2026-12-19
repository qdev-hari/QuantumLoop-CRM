// Which emails go out, and the words of each one.
import {
  defaultHtml,
  EMAIL_EVENTS,
  type EmailEvent,
  type EmailTemplate,
  emailEvent,
  PLACES,
  placesFor,
  sampleValues,
  templateProblems,
} from "@crm/shared/email";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Pencil, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { ApiError, api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import {
  EMAIL_KEY,
  EmailPreview,
  type EmailSetup,
  emailQuery,
  HtmlBox,
  PlaceButtons,
  SaveBar,
  usePlaces,
  useUnsaved,
} from "./shared";

type Row = EmailSetup["events"][number];

const useSaveEvent = (onSuccess?: () => void) =>
  useOptimistic({
    mutationFn: ({ kind, enabled, template }: Pick<Row, "kind" | "enabled" | "template">) =>
      call(api.email.events[":kind"].$put({ param: { kind }, json: { enabled, template } })),
    apply: ({ kind, enabled }) => [
      [
        emailQuery.queryKey,
        (old: EmailSetup) => ({
          ...old,
          events: old.events.map((e) => (e.kind === kind ? { ...e, enabled } : e)),
        }),
      ],
    ],
    invalidate: [EMAIL_KEY],
    success: (r) => r.message,
    onSuccess,
  });

export function EmailsTab({ setup, kind }: { setup: EmailSetup; kind?: string }) {
  const event = kind && emailEvent(kind);
  const row = setup.events.find((e) => e.kind === kind);
  return event && row ? (
    <Editor key={kind} setup={setup} event={event} row={row} />
  ) : (
    <EventList setup={setup} />
  );
}

function EventList({ setup }: { setup: EmailSetup }) {
  const navigate = useNavigate();
  const save = useSaveEvent();
  const rows = new Map(setup.events.map((e) => [e.kind, e]));
  const groups = [...new Set(EMAIL_EVENTS.filter((e) => rows.has(e.kind)).map((e) => e.group))];
  return (
    <div className="grid gap-4">
      {groups.map((group) => (
        <Panel key={group} className="overflow-hidden">
          <PanelHeader title={group} />
          <ul className="pb-2">
            {EMAIL_EVENTS.filter((e) => e.group === group).map((e) => {
              const row = rows.get(e.kind);
              if (!row) return null;
              return (
                <li key={e.kind} className="flex items-center gap-3 px-4 py-2 hover:bg-panel-tint">
                  <Checkbox
                    aria-label={`Send: ${e.label}`}
                    checked={row.enabled}
                    onChange={(x) =>
                      save.mutate({ kind: e.kind, enabled: x.target.checked, template: row.template })
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
                      {e.label}
                      {row.changed && <Badge tone="accent">Your wording</Badge>}
                    </p>
                    <p className="text-[12.5px] text-soft">{e.about}</p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Edit: ${e.label}`}
                    onClick={() =>
                      navigate({ to: "/email-notifications", search: { tab: "emails", email: e.kind } })
                    }
                  >
                    <Pencil /> Edit
                  </Button>
                </li>
              );
            })}
          </ul>
        </Panel>
      ))}
    </div>
  );
}

const same = (a: EmailTemplate, b: EmailTemplate) =>
  (["subject", "intro", "highlight", "outro", "button", "html"] as const).every((k) => a[k] === b[k]);

function Editor({ setup, event, row }: { setup: EmailSetup; event: EmailEvent; row: Row }) {
  const navigate = useNavigate();
  const me = useMe();
  const [draft, setDraft] = useState<EmailTemplate>(row.template);
  const set = (patch: Partial<EmailTemplate>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = !same(draft, row.template);
  useUnsaved(dirty);
  const save = useSaveEvent();
  const refused = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const errors = { ...refused, ...templateProblems(draft) };
  const values = useMemo(
    () => sampleValues(event, setup.company, me.name.split(" ")[0]),
    [event, setup.company, me.name],
  );
  const places = usePlaces(
    (field) => draft[field as keyof EmailTemplate] ?? "",
    (field, text) => set({ [field]: text }),
    "intro",
  );
  const picks = [
    ...placesFor(event).map((key) => ({ key, label: PLACES[key].label })),
    ...(draft.html === null
      ? []
      : [
          { key: "logo", label: "Logo" },
          { key: "intro", label: "Message" },
          { key: "highlight", label: "Highlighted line" },
          { key: "outro", label: "Text after it" },
          { key: "button", label: "Button" },
          { key: "signoff", label: "Sign-off" },
          { key: "footer", label: "Footer" },
        ]),
  ];
  const back = () => navigate({ to: "/email-notifications", search: { tab: "emails" } });

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" onClick={back}>
          <ArrowLeft /> All emails
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-bold">{event.label}</h2>
          <p className="text-[13px] text-soft">{event.about}</p>
        </div>
        <Button
          variant="secondary"
          disabled={same(draft, event.template)}
          onClick={async () => {
            if (
              await confirmAction({
                title: "Go back to the standard wording?",
                description: "Nothing changes for others until you save.",
                confirmLabel: "Use the standard one",
              })
            )
              setDraft(event.template);
          }}
        >
          <RotateCcw /> Standard wording
        </Button>
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Panel>
          <PanelHeader
            title="Wording"
            description="Use **two stars** for bold. Leave a box empty to skip it."
          />
          <div className="grid gap-4 p-4">
            <div className="grid gap-1.5">
              <p className="text-[13px] font-semibold text-soft">
                Placeholders: click one to add it where you are typing
              </p>
              <PlaceButtons places={picks} onPick={places.insert} />
            </div>
            <Field label="Subject" error={errors.subject} required>
              {(p) => (
                <Input
                  {...p}
                  {...places.track("subject")}
                  value={draft.subject}
                  onChange={(e) => set({ subject: e.target.value })}
                />
              )}
            </Field>
            <Field label="Message" error={errors.intro}>
              {(p) => (
                <Textarea
                  {...p}
                  {...places.track("intro")}
                  rows={5}
                  value={draft.intro}
                  onChange={(e) => set({ intro: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Highlighted line"
              hint="Shown large, such as the task's name."
              error={errors.highlight}
            >
              {(p) => (
                <Input
                  {...p}
                  {...places.track("highlight")}
                  value={draft.highlight}
                  onChange={(e) => set({ highlight: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Text after it"
              hint="A line whose placeholders are all empty is left out, such as Project when there is none."
              error={errors.outro}
            >
              {(p) => (
                <Textarea
                  {...p}
                  {...places.track("outro")}
                  rows={4}
                  value={draft.outro}
                  onChange={(e) => set({ outro: e.target.value })}
                />
              )}
            </Field>
            <Field label="Button" hint="It opens the record in the CRM." error={errors.button}>
              {(p) => (
                <Input
                  {...p}
                  {...places.track("button")}
                  value={draft.button}
                  onChange={(e) => set({ button: e.target.value })}
                />
              )}
            </Field>
            <div className="grid justify-items-start gap-2">
              <p className="text-[13px] font-semibold text-soft">Design of this email</p>
              <Segmented
                label="Design of this email"
                value={draft.html === null ? "company" : "own"}
                onChange={(x) =>
                  set({ html: x === "company" ? null : (row.template.html ?? defaultHtml(setup.design)) })
                }
                options={[
                  { value: "company", label: "Same as all emails" },
                  { value: "own", label: "Its own HTML" },
                ]}
              />
            </div>
            {draft.html !== null && (
              <HtmlBox
                value={draft.html}
                onChange={(html) => set({ html })}
                starter={() => defaultHtml(setup.design)}
                error={errors.html}
                track={places.track("html")}
              />
            )}
          </div>
        </Panel>
        <EmailPreview
          className="xl:sticky xl:top-4"
          template={draft}
          design={setup.design}
          values={values}
          logo={setup.logoUrl}
        />
      </div>
      <SaveBar
        dirty={dirty}
        busy={save.isPending}
        label="Save email"
        onDiscard={() => setDraft(row.template)}
        onSave={() => {
          if (!Object.keys(templateProblems(draft)).length)
            save.mutate({ kind: event.kind, enabled: row.enabled, template: draft });
        }}
      />
    </>
  );
}
