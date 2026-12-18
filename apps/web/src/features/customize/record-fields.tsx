// Draws a record's fields from the company's setup: the form inputs, the checks, and the read-only view.
import {
  applies,
  builtIn,
  type CustomValues,
  cleanValue,
  type FieldDef,
  type FileValue,
  isBlank,
  missingFields,
  offered,
  type RecordConfig,
  type RecordType,
  showValue,
} from "@crm/shared/records";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Paperclip, X } from "lucide-react";
import { Fragment, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge, Facts, Tag } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { errorMessage, upload } from "@/lib/api";
import { directoryQuery } from "@/lib/people";
import { cn, formatDay } from "@/lib/utils";

/** A record's values in a form: built-in fields by name, and the company's own under `custom`. */
export type FormValues = { custom: Record<string, unknown> };
export const readField = (values: FormValues, key: string): unknown =>
  key in values.custom ? values.custom[key] : (values as Record<string, unknown>)[key];

/** A copy of the form with one field changed. */
export function withField<T extends FormValues>(
  values: T,
  f: Pick<FieldDef, "key" | "builtIn">,
  v: unknown,
): T {
  return f.builtIn ? { ...values, [f.key]: v } : { ...values, custom: { ...values.custom, [f.key]: v } };
}

/** What is wrong with the form, by field key. The server checks the same things again. */
export function formProblems(
  type: RecordType,
  config: RecordConfig,
  values: FormValues,
  adding: boolean,
  skip: string[] = [],
) {
  const out = missingFields(type, config, (k) => readField(values, k), adding);
  for (const f of config.fields) {
    if (f.builtIn || f.hidden || out[f.key]) continue;
    const value = values.custom[f.key];
    const r = cleanValue(f, value, value);
    if ("problem" in r)
      out[f.key] = r.problem.slice(f.label.length + 2).replace(/^./, (c) => c.toUpperCase());
  }
  for (const k of skip) delete out[k];
  return out;
}

/** Move to the first field with a problem, once it has been drawn. */
export const focusFirstProblem = () =>
  window.setTimeout(() => document.querySelector<HTMLElement>('form [aria-invalid="true"]')?.focus(), 0);

function PersonSelect({
  value,
  onChange,
  ...p
}: {
  value: unknown;
  onChange: (v: number | null) => void;
  id?: string;
}) {
  const { data } = useQuery(directoryQuery);
  const people = data?.users ?? [];
  const gone =
    value && !people.some((u) => u.id === value) ? [{ value: String(value), label: "Former colleague" }] : [];
  return (
    <Select
      {...p}
      value={value ? String(value) : ""}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
      placeholder="—"
      options={[...people.map((u) => ({ value: String(u.id), label: u.name })), ...gone]}
    />
  );
}

/** Uploads at once; the file belongs to the record when the form is saved. */
export function FileButton({
  type,
  label,
  onDone,
  id,
}: {
  type: RecordType;
  label: string;
  onDone: (file: FileValue) => void;
  id?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-label={label}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          try {
            const form = new FormData();
            form.set("file", file);
            onDone((await upload<{ file: FileValue }>(`/files/${type}`, form)).file);
          } catch (err) {
            toast.error(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      />
      <Button id={id} variant="secondary" size="lg" loading={busy} onClick={() => input.current?.click()}>
        <Paperclip /> {label}
      </Button>
    </>
  );
}

const INPUT_TYPES: Partial<Record<FieldDef["type"], string>> = { date: "date", phone: "tel", email: "email" };

export function FieldInput({
  record = "lead",
  field: f,
  value,
  onChange,
  error,
  className,
}: {
  record?: RecordType;
  field: FieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: string | null;
  className?: string;
}) {
  if (f.type === "multi_choice") {
    const chosen = Array.isArray(value) ? (value as string[]) : [];
    const list = f.options.filter((o) => !o.off || chosen.includes(o.key));
    return (
      <fieldset className={cn("min-w-0", className)}>
        <legend className="mb-1 text-[13px] font-semibold text-soft">
          {f.label}
          {f.required && <span className="text-danger"> *</span>}
        </legend>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-x-4 sm:grid-cols-[repeat(2,minmax(0,1fr))] 2xl:grid-cols-[repeat(3,minmax(0,1fr))]">
          {list.map((o) => (
            <Checkbox
              key={o.key}
              label={o.label}
              aria-invalid={error ? true : undefined}
              checked={chosen.includes(o.key)}
              onChange={(e) =>
                // Kept in the order of the list.
                onChange(
                  f.options
                    .map((x) => x.key)
                    .filter((k) => (k === o.key ? e.target.checked : chosen.includes(k))),
                )
              }
            />
          ))}
        </div>
        {error && <p className="mt-1 text-[12.5px] font-semibold text-danger">{error}</p>}
      </fieldset>
    );
  }
  const text = isBlank(value) ? "" : String(value);
  return (
    <Field label={f.label} required={f.required} error={error} className={className}>
      {(p) => {
        if (f.type === "long_text")
          return (
            <Textarea
              {...p}
              rows={2}
              value={text}
              placeholder={f.hint}
              onChange={(e) => onChange(e.target.value)}
            />
          );
        if (f.type === "choice")
          return (
            <Select
              {...p}
              value={text}
              onChange={(e) => onChange(e.target.value)}
              placeholder="—"
              options={offered(f.options, text)}
            />
          );
        if (f.type === "yes_no")
          return (
            <Select
              {...p}
              value={value === true ? "yes" : value === false ? "no" : ""}
              onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "yes")}
              placeholder="—"
              options={[
                { value: "yes", label: "Yes" },
                { value: "no", label: "No" },
              ]}
            />
          );
        if (f.type === "file") {
          const file = value as FileValue | null | undefined;
          return (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {file && (
                <span className="flex min-w-0 items-center gap-1 text-[14px]">
                  <FieldText field={f} value={file} />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => onChange(null)}
                  >
                    <X />
                  </Button>
                </span>
              )}
              <FileButton
                id={p.id}
                type={record}
                label={file ? "Replace" : "Choose file"}
                onDone={(next) => onChange(next)}
              />
            </div>
          );
        }
        if (f.type === "person") return <PersonSelect {...p} value={value} onChange={onChange} />;
        return (
          <Input
            {...p}
            type={INPUT_TYPES[f.type] ?? "text"}
            inputMode={f.type === "number" || f.type === "money" ? "decimal" : undefined}
            value={text}
            placeholder={f.hint}
            onChange={(e) => onChange(e.target.value)}
          />
        );
      }}
    </Field>
  );
}

/** The fields of every section that has any to show. `skip`: drawn elsewhere on the screen. */
export function RecordSections<T extends FormValues>({
  type,
  config,
  values,
  onChange,
  errors,
  adding,
  skip = [],
  cols = 3,
  titleClass = "mb-3 text-[12px] font-bold uppercase tracking-wide text-faint",
  render = {},
}: {
  type: RecordType;
  config: RecordConfig;
  values: T;
  onChange: (next: T) => void;
  errors: Record<string, string>;
  adding: boolean;
  skip?: string[];
  cols?: 2 | 3;
  titleClass?: string;
  /** Built-in fields with an input of their own, by key. */
  render?: Record<
    string,
    (p: {
      field: FieldDef;
      value: unknown;
      onChange: (v: unknown) => void;
      error: string | undefined;
    }) => React.ReactNode
  >;
}) {
  const wide = (f: FieldDef) => f.type === "long_text" || f.type === "multi_choice";
  return config.sections.map((s) => {
    const fields = config.fields.filter(
      (f) =>
        f.section === s.key &&
        !skip.includes(f.key) &&
        applies(type, f, (k) => readField(values, k)) &&
        (adding || !builtIn(type, f.key)?.addOnly),
    );
    if (!fields.length) return null;
    const alone = fields.length === 1 && fields[0]!.label === s.label;
    return (
      <fieldset key={s.key} className="min-w-0">
        <legend className={titleClass}>{s.label}</legend>
        <FormGrid cols={cols} className="items-start">
          {fields.map((f) =>
            render[f.key] ? (
              <Fragment key={f.key}>
                {render[f.key]!({
                  field: f,
                  value: readField(values, f.key),
                  onChange: (v) => onChange(withField(values, f, v)),
                  error: errors[f.key],
                })}
              </Fragment>
            ) : (
              <FieldInput
                key={f.key}
                record={type}
                field={f}
                value={readField(values, f.key)}
                onChange={(v) => onChange(withField(values, f, v))}
                error={errors[f.key]}
                className={cn(
                  wide(f) && (cols === 3 ? "sm:col-span-2 lg:col-span-3" : "sm:col-span-2"),
                  // The section already says it.
                  alone && f.type === "multi_choice" && "[&>legend]:sr-only",
                )}
              />
            ),
          )}
        </FormGrid>
      </fieldset>
    );
  });
}

/** One value. `plain`: words only, for places that are themselves a link. */
export function FieldText({ field: f, value, plain }: { field: FieldDef; value: unknown; plain?: boolean }) {
  const { data } = useQuery({ ...directoryQuery, enabled: f.type === "person" });
  if (isBlank(value)) return null;
  if (f.type === "date") return <>{formatDay(String(value))}</>;
  if (plain) return <>{showValue(f, value, (id) => data?.users.find((u) => u.id === id)?.name)}</>;
  if (f.type === "link") {
    const url = /^https?:\/\//i.test(String(value)) ? String(value) : `https://${value}`;
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex max-w-full items-center gap-1 text-link hover:underline"
      >
        <span className="truncate">{url.replace(/^https?:\/\//i, "")}</span>
        <ExternalLink className="size-3.5 shrink-0" aria-hidden />
      </a>
    );
  }
  if (f.type === "file") {
    const file = value as FileValue;
    return (
      <a
        href={`/api/files/${file.id}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-w-0 max-w-full items-center gap-1 text-link hover:underline"
      >
        <Paperclip className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{file.name}</span>
      </a>
    );
  }
  if (f.type === "phone")
    return (
      <a href={`tel:${value}`} className="text-link hover:underline">
        {String(value)}
      </a>
    );
  if (f.type === "email")
    return (
      <a href={`mailto:${value}`} className="text-link hover:underline">
        {String(value)}
      </a>
    );
  if (f.type === "multi_choice")
    return (
      <span className="flex flex-wrap gap-1.5">
        {(value as string[]).map((k) => (
          <Badge key={k} tone="accent">
            {showValue(f, k ? [k] : null)}
          </Badge>
        ))}
      </span>
    );
  if (f.key === "tags")
    return (
      <span className="flex flex-wrap gap-1">
        {String(value)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
          .map((t) => (
            <Tag key={t} tag={t} />
          ))}
      </span>
    );
  if (f.type === "long_text") return <span className="whitespace-pre-wrap">{String(value)}</span>;
  return <>{showValue(f, value, (id) => data?.users.find((u) => u.id === id)?.name)}</>;
}

/** Every section of a detail page, leaving out fields shown elsewhere on it and sections left empty. */
export function RecordDetails({
  type,
  config,
  record,
  skip = [],
}: {
  type: RecordType;
  config: RecordConfig;
  record: Record<string, unknown> & { custom: CustomValues };
  skip?: string[];
}) {
  const read = (k: string) => (k in record.custom ? record.custom[k] : record[k]);
  return config.sections.map((s) => {
    const fields = config.fields.filter(
      (f) => f.section === s.key && !skip.includes(f.key) && applies(type, f, read),
    );
    if (!fields.some((f) => !isBlank(read(f.key)))) return null;
    // Long notes that are empty only take up room.
    const shown = fields.filter((f) => f.type !== "long_text" || !isBlank(read(f.key)));
    return (
      <section key={s.key} className="grid gap-2.5 border-t border-line pt-4 first:border-t-0 first:pt-0">
        <h3 className="text-[12px] font-bold uppercase tracking-wide text-faint">{s.label}</h3>
        <Facts
          items={shown.map((f) => [
            f.label,
            isBlank(read(f.key)) ? "" : <FieldText key={f.key} field={f} value={read(f.key)} />,
          ])}
        />
      </section>
    );
  });
}
