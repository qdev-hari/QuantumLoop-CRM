// How every email looks: the default design with the CRM's logo, or the company's own HTML.
import {
  BLOCKS,
  defaultHtml,
  designProblems,
  EMAIL_EVENTS,
  EMAIL_FONTS,
  type EmailDesign,
  type EmailFont,
  emailEvent,
  PLACES,
  sampleValues,
} from "@crm/shared/email";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import {
  EMAIL_KEY,
  EmailPreview,
  type EmailSetup,
  HtmlBox,
  PlaceButtons,
  SaveBar,
  usePlaces,
  useUnsaved,
} from "./shared";

const MODES = [
  {
    value: "default",
    title: "Default design",
    about: "Your CRM's logo, colours and wording. Change any part below.",
  },
  {
    value: "html",
    title: "My own HTML",
    about: "Paste a design, or open an .html or .eml file, and place the message in it.",
  },
] as const;

export function DesignTab({ setup }: { setup: EmailSetup }) {
  const me = useMe();
  const [draft, setDraft] = useState<EmailDesign>(setup.design);
  const set = (patch: Partial<EmailDesign>) => setDraft((d) => ({ ...d, ...patch }));
  const dirty = (Object.keys(draft) as Array<keyof EmailDesign>).some((k) => draft[k] !== setup.design[k]);
  useUnsaved(dirty);
  const errors = designProblems(draft);
  const save = useOptimistic({
    mutationFn: (design: EmailDesign) => call(api.email.design.$put({ json: design })),
    invalidate: [EMAIL_KEY],
    success: (r) => r.message,
  });
  // Shown with one of the company's own emails.
  const [kind, setKind] = useState("task_assigned");
  const shown = setup.events.find((e) => e.kind === kind) ?? setup.events[0]!;
  const values = useMemo(
    () => sampleValues(emailEvent(shown.kind)!, setup.company, me.name.split(" ")[0]),
    [shown.kind, setup.company, me.name],
  );
  const places = usePlaces(
    () => draft.html,
    (_, text) => set({ html: text }),
    "html",
  );
  const own = draft.mode === "html";

  const colour = (
    key: "page" | "card" | "text" | "accent" | "band" | "buttonColour",
    label: string,
    hint?: string,
  ) => (
    <Field label={label} hint={hint} error={errors[key]}>
      {(p) => (
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label={`${label}: pick`}
            value={/^#[0-9a-f]{6}$/i.test(draft[key]) ? draft[key] : "#ffffff"}
            onChange={(e) => set({ [key]: e.target.value })}
            className="h-[38px] w-12 shrink-0 cursor-pointer rounded-control bg-field p-1"
          />
          <Input
            {...p}
            value={draft[key]}
            maxLength={7}
            placeholder={key === "band" ? "None" : undefined}
            onChange={(e) => set({ [key]: e.target.value.trim() })}
          />
        </div>
      )}
    </Field>
  );

  return (
    <>
      <div className="grid items-start gap-4 xl:grid-cols-[repeat(2,minmax(0,1fr))]">
        <div className="grid min-w-0 gap-4">
          <div role="radiogroup" aria-label="Design" className="grid gap-3 sm:grid-cols-2">
            {MODES.map((m) => (
              // biome-ignore lint/a11y/useSemanticElements: a card, not a round button
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={draft.mode === m.value}
                onClick={() => set({ mode: m.value })}
                className={cn(
                  "rounded-panel bg-panel p-4 text-left shadow-card transition-shadow",
                  draft.mode === m.value ? "ring-2 ring-focus" : "hover:bg-panel-tint",
                )}
              >
                <span className="block text-[15px] font-semibold">{m.title}</span>
                <span className="mt-1 block text-[13px] text-soft">{m.about}</span>
              </button>
            ))}
          </div>

          {own && (
            <Panel>
              <PanelHeader
                title="Your HTML"
                description="Put {{intro}} where the message goes. Each email fills in its own words."
              />
              <div className="grid gap-4 p-4">
                <PlaceButtons
                  places={[
                    ...Object.entries(BLOCKS).map(([key, label]) => ({ key, label })),
                    ...(["item", "first_name", "company_name", "link"] as const).map((key) => ({
                      key,
                      label: PLACES[key].label,
                    })),
                  ]}
                  onPick={places.insert}
                />
                <HtmlBox
                  value={draft.html}
                  onChange={(html) => set({ html })}
                  starter={() => defaultHtml(draft)}
                  error={errors.html}
                  track={places.track("html")}
                />
              </div>
            </Panel>
          )}

          <Panel>
            <PanelHeader
              title={own ? "Parts placed in your HTML" : "Look"}
              description={
                own ? "The logo, highlighted line, button, sign-off and footer take these." : undefined
              }
            />
            <div className="grid gap-4 p-4">
              <div className="grid gap-1">
                <Checkbox
                  label="Show the logo"
                  checked={draft.logo}
                  onChange={(e) => set({ logo: e.target.checked })}
                />
                <p className="text-[12.5px] text-faint">
                  It is the CRM's own logo.{" "}
                  <Link to="/customize" search={{ tab: "company" }} className="text-link">
                    Change it under Customise
                  </Link>
                  .
                </p>
              </div>
              <Checkbox
                label="Rounded corners"
                checked={draft.rounded}
                onChange={(e) => set({ rounded: e.target.checked })}
              />
              <FormGrid className="items-start">
                <Field label="Logo width" hint="In pixels." error={errors.logoWidth}>
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="numeric"
                      value={draft.logoWidth || ""}
                      onChange={(e) => set({ logoWidth: Number(e.target.value.replace(/\D/g, "")) })}
                    />
                  )}
                </Field>
                <Field label="Font">
                  {(p) => (
                    <Select
                      {...p}
                      value={draft.font}
                      onChange={(e) => set({ font: e.target.value as EmailFont })}
                      options={Object.entries(EMAIL_FONTS).map(([value, f]) => ({ value, label: f.label }))}
                    />
                  )}
                </Field>
                {!own && (
                  <Field label="Alignment">
                    {(p) => (
                      <Select
                        {...p}
                        value={draft.align}
                        onChange={(e) => set({ align: e.target.value as EmailDesign["align"] })}
                        options={[
                          { value: "left", label: "Left" },
                          { value: "center", label: "Centre" },
                        ]}
                      />
                    )}
                  </Field>
                )}
                {colour(
                  "accent",
                  "Main colour",
                  own ? "The highlighted line." : "The highlighted line and the top band.",
                )}
                {colour("buttonColour", "Button colour", "Its words turn white or navy, whichever reads.")}
                {!own && colour("band", "Second colour in the top band", "Blank for no band.")}
                {!own && colour("text", "Text")}
                {!own && colour("card", "Card")}
                {!own && colour("page", "Behind the card")}
              </FormGrid>
              <Field label="Sign-off" error={errors.signoff}>
                {(p) => (
                  <Textarea
                    {...p}
                    rows={2}
                    value={draft.signoff}
                    onChange={(e) => set({ signoff: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Footer" error={errors.footer}>
                {(p) => (
                  <Textarea
                    {...p}
                    rows={3}
                    value={draft.footer}
                    onChange={(e) => set({ footer: e.target.value })}
                  />
                )}
              </Field>
              <FormGrid className="items-start">
                <Field label="Copyright line" hint="{{year}} stays up to date." error={errors.copyright}>
                  {(p) => (
                    <Input
                      {...p}
                      value={draft.copyright}
                      onChange={(e) => set({ copyright: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="Privacy policy link" hint="Blank: not shown." error={errors.privacyUrl}>
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="url"
                      placeholder="www.example.com/privacy"
                      value={draft.privacyUrl}
                      onChange={(e) => set({ privacyUrl: e.target.value })}
                    />
                  )}
                </Field>
              </FormGrid>
              <Field label="Address" hint="Opens in Google Maps. Blank: not shown." error={errors.address}>
                {(p) => (
                  <Input {...p} value={draft.address} onChange={(e) => set({ address: e.target.value })} />
                )}
              </Field>
            </div>
          </Panel>
        </div>
        <div className="grid min-w-0 gap-3 xl:sticky xl:top-4">
          <Field label="Preview with">
            {(p) => (
              <Select
                {...p}
                value={shown.kind}
                onChange={(e) => setKind(e.target.value)}
                options={EMAIL_EVENTS.filter((e) => setup.events.some((x) => x.kind === e.kind)).map((e) => ({
                  value: e.kind,
                  label: `${e.group}: ${e.label}`,
                }))}
              />
            )}
          </Field>
          <EmailPreview
            template={{ ...shown.template, html: null }}
            design={draft}
            values={values}
            logo={setup.logoUrl}
          />
        </div>
      </div>
      <SaveBar
        dirty={dirty}
        busy={save.isPending}
        label="Save design"
        onDiscard={() => setDraft(setup.design)}
        onSave={() => {
          if (!Object.keys(errors).length) save.mutate(draft);
        }}
      />
    </>
  );
}
