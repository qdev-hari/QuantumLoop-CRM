// Field groups for the editable lead fields, shared by Add lead and the edit dialog.
import {
  BUDGET_RANGES,
  DECISION_MAKER_OPTIONS,
  GOOGLE_PRESENCE,
  INTEREST_LEVELS,
  PRIORITIES,
  SERVICES,
  SOCIAL_PRESENCE,
  WEBSITE_QUALITY,
  WEBSITE_STATUS,
} from "@crm/shared/enums";
import { Reveal } from "@/components/motion";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import type { LeadFieldValues } from "./queries";

export type SetField = <K extends keyof LeadFieldValues>(key: K, value: LeadFieldValues[K]) => void;
type Props = { value: LeadFieldValues; set: SetField };

/** Options for a select: the list, plus a stored value that is no longer listed (SPEC 1.3). */
export function withCurrent(list: readonly string[], current: string | null | undefined) {
  return current && !list.includes(current) ? [...list, current] : [...list];
}

export function Section({
  title,
  children,
  className,
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="mb-3 text-[12px] font-bold uppercase tracking-wide text-faint">{title}</legend>
      {children}
    </fieldset>
  );
}

function Pick({
  label,
  list,
  value,
  onChange,
}: {
  label: string;
  list: readonly string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label}>
      {(p) => (
        <Select
          {...p}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="—"
          options={withCurrent(list, value)}
        />
      )}
    </Field>
  );
}

function Text({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    <Field label={label}>
      {(p) => (
        <Input
          {...p}
          type={type}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

export function OnlinePresenceFields({ value, set }: Props) {
  return (
    <FormGrid cols={2}>
      <Pick
        label="Website status"
        list={WEBSITE_STATUS}
        value={value.websiteStatus}
        onChange={(v) => set("websiteStatus", v)}
      />
      <Text
        label="Website URL"
        value={value.websiteUrl}
        onChange={(v) => set("websiteUrl", v)}
        placeholder="company.com"
      />
      <Pick
        label="Website quality"
        list={WEBSITE_QUALITY}
        value={value.websiteQuality}
        onChange={(v) => set("websiteQuality", v)}
      />
      <Pick
        label="Google presence"
        list={GOOGLE_PRESENCE}
        value={value.googlePresence}
        onChange={(v) => set("googlePresence", v)}
      />
      <Pick
        label="Social presence"
        list={SOCIAL_PRESENCE}
        value={value.socialPresence}
        onChange={(v) => set("socialPresence", v)}
      />
    </FormGrid>
  );
}

export function ServicesFields({ value, set }: Props) {
  const selected = new Set(value.servicesRequired);
  const toggle = (s: string, on: boolean) =>
    set(
      "servicesRequired",
      SERVICES.filter((x) => (x === s ? on : selected.has(x))),
    );
  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-4 sm:grid-cols-[repeat(2,minmax(0,1fr))] 2xl:grid-cols-[repeat(3,minmax(0,1fr))]">
        {SERVICES.map((s) => (
          <Checkbox
            key={s}
            label={s}
            checked={selected.has(s)}
            onChange={(e) => toggle(s, e.target.checked)}
          />
        ))}
      </div>
      <Reveal show={selected.has("Other")}>
        <Text
          label="Other service description"
          value={value.otherServiceDescription}
          onChange={(v) => set("otherServiceDescription", v)}
          placeholder="Describe the service"
        />
      </Reveal>
    </div>
  );
}

export function QualificationFields({ value, set }: Props) {
  return (
    <FormGrid cols={3}>
      <Pick
        label="Decision maker"
        list={DECISION_MAKER_OPTIONS}
        value={value.decisionMaker}
        onChange={(v) => set("decisionMaker", v)}
      />
      <Pick
        label="Interest level"
        list={INTEREST_LEVELS}
        value={value.interestLevel}
        onChange={(v) => set("interestLevel", v)}
      />
      <Pick label="Priority" list={PRIORITIES} value={value.priority} onChange={(v) => set("priority", v)} />
    </FormGrid>
  );
}

export function CommercialFields({ value, set }: Props) {
  return (
    <FormGrid cols={3}>
      <Pick
        label="Budget range"
        list={BUDGET_RANGES}
        value={value.budgetRange}
        onChange={(v) => set("budgetRange", v)}
      />
      <Text
        label="Estimated project value"
        value={value.estimatedProjectValue}
        onChange={(v) => set("estimatedProjectValue", v)}
        placeholder="e.g. ₹75,000"
      />
      <Text
        label="Expected timeline"
        value={value.expectedTimeline}
        onChange={(v) => set("expectedTimeline", v)}
        placeholder="e.g. 4-6 weeks"
      />
    </FormGrid>
  );
}

export function NotesFields({ value, set }: Props) {
  const notes = [
    ["qualificationNotes", "Qualification notes", "What makes this lead a good fit?"],
    ["requirementNotes", "Requirement notes", "What does the client need?"],
    ["internalNotes", "Internal notes", "Context for your team"],
  ] as const;
  return (
    <div className="grid gap-4">
      {notes.map(([k, label, ph]) => (
        <Field key={k} label={label}>
          {(p) => (
            <Textarea
              {...p}
              rows={2}
              value={value[k]}
              placeholder={ph}
              onChange={(e) => set(k, e.target.value)}
            />
          )}
        </Field>
      ))}
    </div>
  );
}

/** Tags, follow-up date, designation, alternate phone, industry — used by the edit dialog. */
export function ContactExtraFields({ value, set, industry = true }: Props & { industry?: boolean }) {
  return (
    <FormGrid cols={3}>
      <Text
        label="Follow-up date"
        type="date"
        value={value.followUpDate}
        onChange={(v) => set("followUpDate", v)}
      />
      {industry && (
        <Text
          label="Industry"
          value={value.industry}
          onChange={(v) => set("industry", v)}
          placeholder="e.g. Manufacturing"
        />
      )}
      <Text
        label="Designation"
        value={value.designation}
        onChange={(v) => set("designation", v)}
        placeholder="e.g. Operations Manager"
      />
      <Text
        label="Alternate phone"
        type="tel"
        value={value.alternatePhone}
        onChange={(v) => set("alternatePhone", v)}
        placeholder="Second phone number"
      />
      <Text
        label="Tags"
        value={value.tags}
        onChange={(v) => set("tags", v)}
        placeholder="comma separated, e.g. hot, budget"
      />
    </FormGrid>
  );
}
