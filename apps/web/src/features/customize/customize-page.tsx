// Managers set up their CRM here: field names and new fields, stages, dropdown lists, and the company's
// own name, logo, icon and modules. Changes to records are kept as a draft until saved, then everyone has them.
import { MODULE_REQUIRES, type ModuleKey } from "@crm/shared/access";
import {
  builtIn,
  FIELD_TYPES,
  type FieldDef,
  type FieldType,
  hasOptions,
  MAX_HIGHLIGHTS,
  type Option,
  RECORD_INFO,
  RECORD_TYPES,
  type RecordConfig,
  type RecordType,
  STAGE_TONES,
  type StageDef,
  type StageKind,
  type StageTone,
} from "@crm/shared/records";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Download, Eye, EyeOff, ImagePlus, Pencil, Plus, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { CompanyLogo } from "@/components/layout/company-logo";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel, PanelHeader, Skeleton } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { ApiError, api, call, errorMessage, upload } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { setupQuery } from "@/lib/setup";
import { cn, formatDay, plural } from "@/lib/utils";
import { CaseRules } from "./case-rules";
import { StaffLists, SupportAccess, TaskRules } from "./company-rules";
import { ICON_BOX, isPicture, LOGO_BOX, PICTURE_TYPES, picturePng } from "./logo-image";

export const CUSTOMIZE_TABS = ["fields", "stages", "lists", "visits", "company"] as const;
type Tab = (typeof CUSTOMIZE_TABS)[number];

let counter = 0;
/** A stand-in key for something new; the server gives it a lasting one. */
const newKey = () => {
  counter += 1;
  return `new:${counter}`;
};

function moved<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}
const replaced = <T,>(list: T[], i: number, item: T) => list.map((x, j) => (j === i ? item : x));

export function CustomizePage({ tab: askedTab, record }: { tab?: Tab; record?: RecordType }) {
  const navigate = useNavigate();
  const me = useMe();
  const { data } = useSuspenseQuery(setupQuery);
  // Only the kinds of record this company uses.
  const kinds = RECORD_TYPES.filter((t) => me.modules.includes(RECORD_INFO[t].module));
  const type = record && kinds.includes(record) ? record : (kinds[0] ?? "lead");
  const asked = askedTab === "visits" && type !== "case" ? "fields" : askedTab;
  const tab = kinds.length ? (asked ?? "fields") : "company";
  // One draft per kind, so looking at the other one loses nothing.
  const [drafts, setDrafts] = useState<Partial<Record<RecordType, RecordConfig>>>({});
  const draft = drafts[type] ?? null;
  const setDraft = (next: RecordConfig | null) => setDrafts({ ...drafts, [type]: next ?? undefined });
  const [inUse, setInUse] = useState<InUse | null>(null);
  const config = draft ?? data[type].config;
  const changed = (t: RecordType) =>
    drafts[t] !== undefined && JSON.stringify(drafts[t]) !== JSON.stringify(data[t].config);
  const dirty = changed(type);
  const anyDirty = RECORD_TYPES.some(changed);
  const edit = (patch: Partial<RecordConfig>) => setDraft({ ...config, ...patch });

  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      if (!anyDirty || current.pathname === next.pathname) return false;
      return !(await confirmAction({
        title: "Leave without saving?",
        description: "Your changes to the setup will be lost.",
        confirmLabel: "Leave",
        danger: true,
      }));
    },
    enableBeforeUnload: anyDirty,
  });

  const qc = useQueryClient();
  const save = useOptimistic({
    mutationFn: (extra: { moves: Record<string, string>; erase: string[] }) =>
      call(
        api.customize.records[":type"].$put({
          param: { type },
          json: { version: data[type].version, config, ...extra },
        }),
      ),
    onSuccess: (r) => {
      qc.setQueryData(
        setupQuery.queryKey,
        (old) => old && { ...old, [type]: { version: r.version, config: r.config } },
      );
      setDraft(null);
      setInUse(null);
    },
    invalidate: [
      ["customize"],
      ["leads"],
      ["lead"],
      ["cases"],
      ["tasks"],
      ["task"],
      ["projects"],
      ["companies"],
      ["company"],
      ["dashboard"],
    ],
    success: (r) => r.message,
    silent: true,
  });
  const send = (extra = { moves: {} as Record<string, string>, erase: [] as string[] }) =>
    save.mutate(extra, {
      onError: (err) => {
        // Removing something that records still use: ask what should happen to them.
        const used = err instanceof ApiError && err.status === 409 ? err : null;
        const stages = used?.extra.stages as InUse["stages"] | undefined;
        if (used && stages)
          setInUse({ stages, fields: (used.fields as unknown as InUse["fields"] | undefined) ?? [] });
        else toast.error(errorMessage(err));
      },
    });

  return (
    <>
      <PageHeader title="Customise" subtitle="Make the CRM speak your company's language." />
      <div className="flex min-w-0 flex-wrap gap-2">
        {kinds.length > 1 && tab !== "company" && (
          <Segmented
            label="Kind of record"
            value={type}
            onChange={(t) => navigate({ to: "/customize", search: { tab, record: t }, replace: true })}
            options={kinds.map((t) => ({ value: t, label: data[t].config.names.many }))}
          />
        )}
        <Segmented
          label="What to customise"
          value={tab}
          onChange={(t) => navigate({ to: "/customize", search: { tab: t, record: type }, replace: true })}
          options={[
            ...(kinds.length
              ? ([
                  { value: "fields", label: `${config.names.one} fields` },
                  { value: "stages", label: RECORD_INFO[type].stages },
                  { value: "lists", label: RECORD_INFO[type].lists.length ? "Names and lists" : "Names" },
                ] as const)
              : []),
            ...(type === "case" ? ([{ value: "visits", label: "Visit rules" }] as const) : []),
            { value: "company", label: "Company" },
          ]}
        />
      </div>
      <div className="mt-4 grid gap-4 pb-24">
        {tab === "fields" && <FieldsTab type={type} config={config} edit={edit} />}
        {tab === "stages" && <StagesTab type={type} config={config} edit={edit} />}
        {tab === "lists" && <ListsTab type={type} config={config} edit={edit} />}
        {tab === "visits" && <CaseRules />}
        {tab === "company" && (
          <>
            <CompanyTab />
            <StaffLists />
            <TaskRules />
            <SupportAccess />
          </>
        )}
      </div>
      {dirty && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-raised px-4 py-3 pb-safe shadow-pop">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-end gap-2">
            <p className="min-w-0 flex-1 text-right text-[13.5px] text-soft">
              Changes are not saved yet. Saving applies them for everyone.
            </p>
            <Button variant="secondary" onClick={() => setDraft(null)} disabled={save.isPending}>
              Discard
            </Button>
            <Button loading={save.isPending} onClick={() => send()}>
              Save setup
            </Button>
          </div>
        </div>
      )}
      {inUse && (
        <InUseDialog
          type={type}
          saved={data[type].config}
          inUse={inUse}
          config={config}
          busy={save.isPending}
          onClose={() => setInUse(null)}
          onConfirm={send}
        />
      )}
    </>
  );
}

// ---------- removing things in use ----------

type InUse = {
  stages: Array<{ key: string; label: string; count: number }>;
  fields: Array<{ key: string; label: string; count: number }>;
};

function InUseDialog({
  type,
  saved,
  inUse,
  config,
  busy,
  onClose,
  onConfirm,
}: {
  type: RecordType;
  /** The setup as it stands, with the stages that are going. */
  saved: RecordConfig;
  inUse: InUse;
  config: RecordConfig;
  busy: boolean;
  onClose: () => void;
  onConfirm: (extra: { moves: Record<string, string>; erase: string[] }) => void;
}) {
  const { one, many } = config.names;
  const count = (n: number) => plural(n, one.toLowerCase(), many.toLowerCase());
  // Where finishing means something to others, finished ones go with finished ones.
  const kindOf = (key: string) => saved.stages.find((s) => s.key === key)?.kind ?? "open";
  const targetsFor = (key: string) =>
    config.stages.filter(
      (s) =>
        s.kind !== "lost" &&
        (!RECORD_INFO[type].needs.length || (s.kind === "open") === (kindOf(key) === "open")),
    );
  const [moves, setMoves] = useState<Record<string, string>>(
    Object.fromEntries(inUse.stages.map((s) => [s.key, targetsFor(s.key)[0]?.key ?? ""])),
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Still in use" description="Decide what happens to these records." size="sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm({ moves, erase: inUse.fields.map((f) => f.key) });
          }}
        >
          {inUse.stages.map((s) => (
            <Field key={s.key} label={`${count(s.count)} in "${s.label}" go to`}>
              {(p) => (
                <Select
                  {...p}
                  value={moves[s.key]}
                  onChange={(e) => setMoves({ ...moves, [s.key]: e.target.value })}
                  options={targetsFor(s.key).map((t) => ({ value: t.key, label: t.label }))}
                />
              )}
            </Field>
          ))}
          {inUse.fields.length > 0 && (
            <div className="rounded-control border border-transparent bg-danger-soft p-3 text-[13.5px] text-danger">
              <p className="font-semibold">This erases what people typed, for good:</p>
              <ul className="mt-1 list-disc pl-5">
                {inUse.fields.map((f) => (
                  <li key={f.key}>
                    {f.label}, on {count(f.count)}
                  </li>
                ))}
              </ul>
              <p className="mt-1">To keep it, cancel and hide the field instead.</p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant={inUse.fields.length ? "danger" : "primary"} loading={busy}>
              {inUse.fields.length ? "Erase and save" : "Move and save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- shared pieces ----------

type TabProps = { type: RecordType; config: RecordConfig; edit: (patch: Partial<RecordConfig>) => void };

function Order({
  i,
  last,
  name,
  onMove,
}: {
  i: number;
  last: number;
  name: string;
  onMove: (to: number) => void;
}) {
  return (
    <span className="flex shrink-0">
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={i === 0}
        aria-label={`Move ${name} up`}
        onClick={() => onMove(i - 1)}
      >
        <ArrowUp />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={i === last}
        aria-label={`Move ${name} down`}
        onClick={() => onMove(i + 1)}
      >
        <ArrowDown />
      </Button>
    </span>
  );
}

/** The options of a dropdown. Removed ones stay on records that have them, so they only leave the list. */
function OptionsEditor({ value, onChange }: { value: Option[]; onChange: (next: Option[]) => void }) {
  const [text, setText] = useState("");
  const on = value.filter((o) => !o.off);
  const off = value.filter((o) => o.off);
  const put = (next: Option[]) => onChange([...next, ...off]);
  const add = () => {
    // Several at once can be pasted, one per line or with commas.
    const names = text
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter((x) => x && !on.some((o) => o.label.toLowerCase() === x.toLowerCase()));
    if (names.length) put([...on, ...[...new Set(names)].map((label) => ({ key: newKey(), label }))]);
    setText("");
  };
  return (
    <div className="grid gap-1.5">
      <ul className="grid gap-1.5">
        {on.map((o, i) => (
          <li key={o.key} className="flex items-center gap-1">
            <Input
              aria-label={`Option ${i + 1}`}
              value={o.label}
              maxLength={100}
              onChange={(e) => put(replaced(on, i, { ...o, label: e.target.value }))}
            />
            <Order i={i} last={on.length - 1} name={o.label} onMove={(to) => put(moved(on, i, to))} />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${o.label}`}
              onClick={() => put(on.filter((_, j) => j !== i))}
            >
              <X />
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Input
          aria-label="New option"
          placeholder="Add an option"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
        />
        <Button type="button" variant="secondary" size="lg" onClick={add} disabled={!text.trim()}>
          <Plus /> Add
        </Button>
      </div>
    </div>
  );
}

// ---------- fields ----------

function FieldsTab({ type, config, edit }: TabProps) {
  const [editing, setEditing] = useState<FieldDef | null>(null);
  const [sectionName, setSectionName] = useState("");
  const update = (f: FieldDef) => edit({ fields: config.fields.map((x) => (x.key === f.key ? f : x)) });

  /** Swap with the neighbour in the same section; the order in between belongs to other sections. */
  const reorder = (f: FieldDef, by: -1 | 1) => {
    const mates = config.fields.filter((x) => x.section === f.section);
    const other = mates[mates.findIndex((x) => x.key === f.key) + by];
    if (!other) return;
    edit({
      fields: config.fields.map((x) => (x.key === f.key ? other : x.key === other.key ? f : x)),
    });
  };
  const blank = (section: string): FieldDef => ({
    key: newKey(),
    label: "",
    type: "text",
    section,
    hint: "",
    required: false,
    hidden: false,
    inList: false,
    options: [],
    builtIn: false,
  });

  return (
    <>
      <p className="max-w-3xl text-[13.5px] text-soft">
        {RECORD_INFO[type].always} are always asked for. Built-in fields can be renamed, required or hidden;
        hiding one keeps what is in it. Fields you add can also be deleted.
      </p>
      {config.sections.map((s, si) => {
        const fields = config.fields.filter((f) => f.section === s.key);
        return (
          <Panel key={s.key} className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel-tint px-4 py-2.5">
              <Input
                aria-label="Section name"
                className="h-8 w-full max-w-64 font-bold"
                value={s.label}
                maxLength={60}
                onChange={(e) =>
                  edit({ sections: replaced(config.sections, si, { ...s, label: e.target.value }) })
                }
              />
              <span className="flex-1" />
              <Order
                i={si}
                last={config.sections.length - 1}
                name={s.label}
                onMove={(to) => edit({ sections: moved(config.sections, si, to) })}
              />
              {fields.length === 0 && config.sections.length > 1 && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove section ${s.label}`}
                  onClick={() => edit({ sections: config.sections.filter((x) => x.key !== s.key) })}
                >
                  <Trash2 />
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={() => setEditing(blank(s.key))}>
                <Plus /> Add field
              </Button>
            </div>
            <ul className="divide-y divide-line">
              {fields.map((f, i) => (
                <li
                  key={f.key}
                  className={cn("flex min-w-0 items-center gap-2 px-4 py-2", f.hidden && "opacity-60")}
                >
                  <div className="min-w-0 flex-1">
                    <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-[14px] font-semibold">
                      {f.label}
                      {f.required && <Badge tone="warning">Required</Badge>}
                      {f.inList && <Badge tone="blue">In list</Badge>}
                      {f.hidden && <Badge>Hidden</Badge>}
                      {!f.builtIn && <Badge tone="violet">Added</Badge>}
                    </p>
                    <p className="truncate text-[12.5px] text-soft">
                      {FIELD_TYPES[f.type]}
                      {hasOptions(f.type) &&
                        `: ${f.options
                          .filter((o) => !o.off)
                          .map((o) => o.label)
                          .join(", ")}`}
                    </p>
                  </div>
                  <Order
                    i={i}
                    last={fields.length - 1}
                    name={f.label}
                    onMove={(to) => reorder(f, to > i ? 1 : -1)}
                  />
                  {!(f.builtIn && builtIn(type, f.key)?.locked) && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${f.hidden ? "Show" : "Hide"} ${f.label}`}
                      title={f.hidden ? "Show" : "Hide"}
                      onClick={() => update({ ...f, hidden: !f.hidden })}
                    >
                      {f.hidden ? <EyeOff /> : <Eye />}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Edit ${f.label}`}
                    onClick={() => setEditing(f)}
                  >
                    <Pencil />
                  </Button>
                </li>
              ))}
              {!fields.length && <li className="px-4 py-3 text-[13.5px] text-faint">No fields here yet.</li>}
            </ul>
          </Panel>
        );
      })}
      <form
        className="flex max-w-md gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!sectionName.trim()) return;
          edit({ sections: [...config.sections, { key: newKey(), label: sectionName.trim() }] });
          setSectionName("");
        }}
      >
        <Input
          aria-label="New section"
          placeholder="New section, e.g. Loan details"
          value={sectionName}
          maxLength={60}
          onChange={(e) => setSectionName(e.target.value)}
        />
        <Button type="submit" variant="secondary" size="lg" disabled={!sectionName.trim()}>
          <Plus /> Add section
        </Button>
      </form>
      {editing && (
        <FieldDialog
          type={type}
          field={editing}
          config={config}
          onClose={() => setEditing(null)}
          onSave={(f) => {
            const there = config.fields.some((x) => x.key === f.key);
            if (there) update(f);
            else edit({ fields: [...config.fields, f] });
            setEditing(null);
          }}
          onDelete={() => {
            edit({ fields: config.fields.filter((x) => x.key !== editing.key) });
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function FieldDialog({
  type,
  field,
  config,
  onClose,
  onSave,
  onDelete,
}: {
  type: RecordType;
  field: FieldDef;
  config: RecordConfig;
  onClose: () => void;
  onSave: (f: FieldDef) => void;
  onDelete: () => void;
}) {
  const [f, setF] = useState(field);
  const [error, setError] = useState<Record<string, string>>({});
  const set = (patch: Partial<FieldDef>) => setF({ ...f, ...patch });
  const exists = config.fields.some((x) => x.key === f.key);
  // The type is fixed once saved, because records may already hold values of that type.
  const unsaved = f.key.startsWith("new:");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={exists ? `Edit "${field.label}"` : "Add field"}>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const label = f.label.trim();
            const found: Record<string, string> = {};
            if (!label) found.label = "Enter a name.";
            else if (
              config.fields.some(
                (x) => x.key !== f.key && !x.hidden && x.label.toLowerCase() === label.toLowerCase(),
              )
            )
              found.label = "Another field has this name.";
            if (hasOptions(f.type) && !f.options.some((o) => !o.off && o.label.trim()))
              found.options = "Add at least one option.";
            setError(found);
            if (!Object.keys(found).length)
              onSave({
                ...f,
                label,
                options: hasOptions(f.type) ? f.options.filter((o) => o.label.trim()) : [],
              });
          }}
        >
          <FormGrid className="items-start">
            <Field label="Name" error={error.label} required>
              {(p) => (
                <Input
                  {...p}
                  value={f.label}
                  maxLength={60}
                  onChange={(e) => set({ label: e.target.value })}
                  autoFocus
                />
              )}
            </Field>
            <Field
              label="Type"
              hint={f.builtIn || !unsaved ? "The type can't be changed." : "It can't be changed once saved."}
            >
              {(p) => (
                <Select
                  {...p}
                  value={f.type}
                  disabled={!unsaved}
                  onChange={(e) => set({ type: e.target.value as FieldType })}
                  options={Object.entries(FIELD_TYPES).map(([value, label]) => ({ value, label }))}
                />
              )}
            </Field>
            <Field label="Section">
              {(p) => (
                <Select
                  {...p}
                  value={f.section}
                  onChange={(e) => set({ section: e.target.value })}
                  options={config.sections.map((s) => ({ value: s.key, label: s.label }))}
                />
              )}
            </Field>
            <Field label="Example shown in the empty box">
              {(p) => (
                <Input
                  {...p}
                  value={f.hint}
                  maxLength={200}
                  onChange={(e) => set({ hint: e.target.value })}
                />
              )}
            </Field>
          </FormGrid>
          <div>
            <Checkbox
              label={
                builtIn(type, f.key)?.later
                  ? "Required (not for this field: it is filled in later)"
                  : "Required"
              }
              disabled={f.builtIn && builtIn(type, f.key)?.later}
              checked={f.required}
              onChange={(e) => set({ required: e.target.checked })}
            />
            {!RECORD_INFO[type].listed.includes(f.key) && (
              <Checkbox
                label={
                  hasOptions(f.type) || f.type === "yes_no"
                    ? "Show in the list, and filter by it"
                    : "Show in the list"
                }
                checked={f.inList}
                onChange={(e) => set({ inList: e.target.checked })}
              />
            )}
          </div>
          {hasOptions(f.type) && (
            <div className="grid gap-1.5">
              <p className="text-[13px] font-semibold text-soft">Options</p>
              <OptionsEditor value={f.options} onChange={(options) => set({ options })} />
              <p className="text-[12.5px] text-faint">
                Renaming an option renames it everywhere. Records that use a removed option keep it.
              </p>
              {error.options && <p className="text-[12.5px] font-semibold text-danger">{error.options}</p>}
            </div>
          )}
          <DialogFooter>
            {exists && !f.builtIn && (
              <Button type="button" variant="danger" className="sm:mr-auto" onClick={onDelete}>
                <Trash2 /> Delete field
              </Button>
            )}
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{exists ? "Done" : "Add field"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- stages ----------

const TONE_LABELS: Record<StageTone, string> = {
  neutral: "Grey",
  blue: "Blue",
  violet: "Violet",
  orange: "Orange",
  warning: "Amber",
  danger: "Red",
  success: "Green",
};

function StagesTab({ type, config, edit }: TabProps) {
  const { stages } = config;
  const [editing, setEditing] = useState<StageDef | null>(null);
  const many = config.names.many.toLowerCase();
  const word = RECORD_INFO[type].stages === "Stages" ? "stage" : "status";
  const remove = (key: string) =>
    edit({
      stages: stages
        .filter((s) => s.key !== key)
        .map((s) => ({ ...s, next: s.next?.filter((k) => k !== key) ?? null })),
      followUpStage: config.followUpStage === key ? null : config.followUpStage,
    });
  const label = (key: string) => stages.find((s) => s.key === key)?.label;
  return (
    <>
      <Panel className="overflow-hidden">
        <PanelHeader
          title={RECORD_INFO[type].stages}
          description={`New ${many} start in the first one. Managers can always make any move.`}
          actions={
            <Button
              size="sm"
              onClick={() =>
                setEditing({
                  key: newKey(),
                  label: "",
                  kind: "open",
                  tone: "neutral",
                  next: null,
                  restricted: false,
                  highlight: false,
                })
              }
            >
              <Plus /> Add {word}
            </Button>
          }
        />
        <ul className="divide-y divide-line">
          {stages.map((s, i) => (
            <li key={s.key} className="flex min-w-0 items-center gap-2 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={s.tone} className={cn(s.kind === "lost" && "line-through decoration-1")}>
                    {s.label}
                  </Badge>
                  {s.kind !== "open" && (
                    <span className="text-[12.5px] text-soft">{RECORD_INFO[type].kinds[s.kind]}</span>
                  )}
                  {s.restricted && <Badge tone="warning">Managers only</Badge>}
                  {type === "lead" && s.highlight && <Badge tone="blue">On dashboard</Badge>}
                </p>
                <p className="mt-0.5 truncate text-[12.5px] text-soft">
                  {s.next === null
                    ? `Can go to any ${word}`
                    : s.next.length
                      ? `Can go to ${s.next.map(label).filter(Boolean).join(", ")}`
                      : "Stays here"}
                </p>
              </div>
              <Order
                i={i}
                last={stages.length - 1}
                name={s.label}
                onMove={(to) => edit({ stages: moved(stages, i, to) })}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Edit ${s.label}`}
                onClick={() => setEditing(s)}
              >
                <Pencil />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={
                  stages.length === 1 ||
                  (RECORD_INFO[type].needs.includes(s.kind) &&
                    stages.filter((x) => x.kind === s.kind).length === 1)
                }
                aria-label={`Remove ${s.label}`}
                onClick={() => remove(s.key)}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      </Panel>
      {RECORD_INFO[type].followUp && (
        <Field
          label={
            type === "lead"
              ? "When someone asks a manager to follow up, move it to"
              : "When a follow-up is added, move it to"
          }
          hint="Finished ones are never moved."
          className="max-w-md"
        >
          {(p) => (
            <Select
              {...p}
              value={config.followUpStage ?? ""}
              onChange={(e) => edit({ followUpStage: e.target.value || null })}
              placeholder="Leave it where it is"
              options={stages.filter((s) => s.kind === "open").map((s) => ({ value: s.key, label: s.label }))}
            />
          )}
        </Field>
      )}
      {editing && (
        <StageDialog
          type={type}
          stage={editing}
          config={config}
          onClose={() => setEditing(null)}
          onSave={(s) => {
            const i = stages.findIndex((x) => x.key === s.key);
            edit({ stages: i < 0 ? [...stages, s] : replaced(stages, i, s) });
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function StageDialog({
  type,
  stage,
  config,
  onClose,
  onSave,
}: {
  type: RecordType;
  stage: StageDef;
  config: RecordConfig;
  onClose: () => void;
  onSave: (s: StageDef) => void;
}) {
  const word = RECORD_INFO[type].stages === "Stages" ? "stage" : "status";
  const kinds = Object.entries(RECORD_INFO[type].kinds);
  const [s, setS] = useState(stage);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<StageDef>) => setS({ ...s, ...patch });
  const others = config.stages.filter((x) => x.key !== s.key);
  const full = others.filter((x) => x.highlight).length >= MAX_HIGHLIGHTS;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={stage.label ? `Edit "${stage.label}"` : `Add ${word}`}>
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const label = s.label.trim();
            if (!label) return setError("Enter a name.");
            if (others.some((x) => x.label.toLowerCase() === label.toLowerCase()))
              return setError("Another one has this name.");
            onSave({ ...s, label });
          }}
        >
          <FormGrid cols={3} className="items-start">
            <Field label="Name" error={error} required>
              {(p) => (
                <Input
                  {...p}
                  value={s.label}
                  maxLength={40}
                  onChange={(e) => {
                    set({ label: e.target.value });
                    setError(null);
                  }}
                  autoFocus
                />
              )}
            </Field>
            {kinds.length > 1 && (
              <Field label="Meaning">
                {(p) => (
                  <Select
                    {...p}
                    value={s.kind}
                    onChange={(e) => set({ kind: e.target.value as StageKind })}
                    options={kinds.map(([value, label]) => ({ value, label }))}
                  />
                )}
              </Field>
            )}
            <Field label="Colour">
              {(p) => (
                <Select
                  {...p}
                  value={s.tone}
                  onChange={(e) => set({ tone: e.target.value as StageTone })}
                  options={STAGE_TONES.map((t) => ({ value: t, label: TONE_LABELS[t] }))}
                />
              )}
            </Field>
          </FormGrid>
          <p className="text-[12.5px] text-soft">{RECORD_INFO[type].kindHelp}</p>
          <div>
            <Checkbox
              label="Only people who look after others may move it here"
              checked={s.restricted}
              onChange={(e) => set({ restricted: e.target.checked })}
            />
            {type === "lead" && (
              <Checkbox
                label={`Count it on the managers' dashboard (up to ${MAX_HIGHLIGHTS})`}
                checked={s.highlight}
                disabled={full && !s.highlight}
                onChange={(e) => set({ highlight: e.target.checked })}
              />
            )}
            <Checkbox
              label="Limit where it can go next"
              checked={s.next !== null}
              onChange={(e) => set({ next: e.target.checked ? [] : null })}
            />
          </div>
          {s.next !== null && (
            <fieldset className="min-w-0 rounded-control border border-line px-3 py-2">
              <legend className="px-1 text-[12.5px] font-semibold text-soft">From here it can go to</legend>
              <div className="grid gap-x-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
                {others.map((o) => (
                  <Checkbox
                    key={o.key}
                    label={o.label}
                    checked={s.next!.includes(o.key)}
                    onChange={(e) =>
                      set({
                        next: e.target.checked ? [...s.next!, o.key] : s.next!.filter((k) => k !== o.key),
                      })
                    }
                  />
                ))}
              </div>
            </fieldset>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Done</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------- names and lists ----------

function ListsTab({ type, config, edit }: TabProps) {
  const { names, lists } = config;
  return (
    <>
      <Panel>
        <PanelHeader title="What you call them" description="Used in the menu, page titles and buttons." />
        <div className="max-w-xl p-4">
          <FormGrid>
            <Field label="One" hint="Such as Lead, Enquiry or Patient.">
              {(p) => (
                <Input
                  {...p}
                  value={names.one}
                  maxLength={30}
                  onChange={(e) => edit({ names: { ...names, one: e.target.value } })}
                />
              )}
            </Field>
            <Field label="Several" hint="Such as Leads, Enquiries or Patients.">
              {(p) => (
                <Input
                  {...p}
                  value={names.many}
                  maxLength={30}
                  onChange={(e) => edit({ names: { ...names, many: e.target.value } })}
                />
              )}
            </Field>
          </FormGrid>
        </div>
      </Panel>
      <div className="grid items-start gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
        {RECORD_INFO[type].lists.map((l) => (
          <Panel key={`${type}-${l.key}`}>
            <PanelHeader title={l.label} description={l.description} />
            <div className="p-4">
              <OptionsEditor
                value={lists[l.key]}
                onChange={(next) => edit({ lists: { ...lists, [l.key]: next } })}
              />
            </div>
          </Panel>
        ))}
      </div>
      <p className="text-[13px] text-soft">Other dropdowns are on the fields tab: edit the field.</p>
    </>
  );
}

// ---------- company ----------

const companyQuery = {
  queryKey: ["customize", "company"],
  queryFn: () => call(api.customize.company.$get()),
} as const;

const COMPANY_KEYS = [["customize"], ["me"]];

const PICTURES = {
  logo: {
    title: "Logo",
    description: "On the sign-in page, the menu, invoices and project reports. SVG, PNG, JPEG or WebP.",
    box: LOGO_BOX,
    size: "max-h-16 max-w-[220px]",
    add: "Add a logo",
    change: "Change logo",
  },
  icon: {
    title: "Icon",
    description:
      "A small square mark, at the top of the menu and on the browser tab. SVG, PNG, JPEG or WebP.",
    box: ICON_BOX,
    size: "max-h-16 max-w-16",
    add: "Add an icon",
    change: "Change icon",
  },
} as const;

/** The company's logo or its icon: shown, changed and removed. */
function PictureSetting({
  which,
  url,
  name,
}: {
  which: keyof typeof PICTURES;
  url: string | null;
  name: string;
}) {
  const { title, description, box, size, add, change } = PICTURES[which];
  const qc = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const remove = useOptimistic({
    mutationFn: () => call(api.customize[which].$delete()),
    invalidate: COMPANY_KEYS,
    success: (r) => r.message,
  });

  const choose = async (file: File | undefined) => {
    if (!file) return;
    if (!isPicture(file)) return void toast.error("Choose a picture (SVG, PNG, JPEG or WebP).");
    setBusy(true);
    try {
      const body = new FormData();
      body.set(which, await picturePng(file, box), `${which}.png`);
      toast.success((await upload<{ message: string }>(`/customize/${which}`, body)).message);
      for (const queryKey of COMPANY_KEYS) qc.invalidateQueries({ queryKey });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel>
      <PanelHeader title={title} description={description} />
      <div className="flex flex-wrap items-center gap-3 p-4">
        {url && <CompanyLogo src={url} name={name} className={size} />}
        <input
          ref={picker}
          type="file"
          accept={PICTURE_TYPES}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            choose(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button variant="secondary" loading={busy} onClick={() => picker.current?.click()}>
          <ImagePlus /> {url ? change : add}
        </Button>
        {url && (
          <Button variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>
            <Trash2 /> Remove
          </Button>
        )}
      </div>
    </Panel>
  );
}

const PLAN_STATE: Record<
  string,
  { label: string; tone: "success" | "warning" | "danger" | "blue" | "neutral" }
> = {
  free: { label: "Free", tone: "neutral" },
  unpaid: { label: "Not paid yet", tone: "danger" },
  trial: { label: "Free trial", tone: "blue" },
  paid: { label: "Paid", tone: "success" },
  due_soon: { label: "Ends soon", tone: "warning" },
  overdue: { label: "Ended", tone: "danger" },
};

/** What the company pays for, as the people who run the platform wrote it down. Not changed here. */
function PlanPanel({
  plan,
}: {
  plan: {
    name: string | null;
    price: number;
    period: string;
    state: string;
    dueOn: string | null;
    onTrial: boolean;
    maxUsers: number | null;
  } | null;
}) {
  if (!plan)
    return (
      <Panel>
        <PanelHeader title="Your plan" description="No plan is set for this company." />
      </Panel>
    );
  const s = PLAN_STATE[plan.state] ?? PLAN_STATE.paid!;
  const price = plan.price
    ? `₹${plan.price.toLocaleString("en-IN")} a ${plan.period === "year" ? "year" : "month"}`
    : "Free";
  return (
    <Panel>
      <PanelHeader
        title="Your plan"
        description="To change it, or to pay, contact the people who run this CRM through Help and support."
      />
      <div className="grid gap-1 px-4 pb-4 text-[14px]">
        <p className="flex flex-wrap items-center gap-2">
          <b>{plan.name ?? "Your own price"}</b> · {price} <Badge tone={s.tone}>{s.label}</Badge>
        </p>
        {plan.dueOn && (
          <p className="text-soft">
            {plan.onTrial ? "Trial" : "Paid"} {plan.state === "overdue" ? "ended on" : "until"}{" "}
            {formatDay(plan.dueOn)}
          </p>
        )}
        {plan.maxUsers && <p className="text-soft">Up to {plan.maxUsers} active users</p>}
      </div>
    </Panel>
  );
}

function CompanyTab() {
  const { data } = useQuery(companyQuery);
  const [form, setForm] = useState<{ name: string; on: string[] } | null>(null);
  const save = useOptimistic({
    mutationFn: (v: { name: string; on: string[] }) =>
      call(api.customize.company.$put({ json: { name: v.name, modules: v.on } })),
    invalidate: COMPANY_KEYS,
    success: (r) => r.message,
    onSuccess: () => setForm(null),
  });
  if (!data) return <Skeleton className="h-64" />;
  const saved = { name: data.name, on: data.modules.filter((m) => m.on).map((m) => m.key as string) };
  const value = form ?? saved;
  const on = new Set(value.on);
  const needed = new Set(value.on.flatMap((m) => MODULE_REQUIRES[m as ModuleKey] ?? []) as string[]);
  const groups = [...new Set(data.modules.map((m) => m.group))];

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <PlanPanel plan={data.plan} />
        <Panel>
          <PanelHeader
            title="A copy of all your data"
            description="Every table in one Excel file, and every uploaded file, in a zip. Passwords are left out. It is written in the activity log."
          />
          <div className="px-4 pb-4">
            <Button variant="secondary" asChild>
              <a href="/api/company-export">
                <Download /> Download everything
              </a>
            </Button>
          </div>
        </Panel>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <PictureSetting which="logo" url={data.logoUrl} name={data.name} />
        <PictureSetting which="icon" url={data.iconUrl} name={data.name} />
      </div>
      <Panel>
        <PanelHeader
          title="Name and modules"
          description="Switching a module off hides it for everyone here. Its data is kept and comes back with it."
        />
        <form
          className="grid gap-4 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(value);
          }}
        >
          <Field label="Company name" className="max-w-md" required>
            {(p) => (
              <Input
                {...p}
                value={value.name}
                maxLength={80}
                onChange={(e) => setForm({ ...value, name: e.target.value })}
                required
              />
            )}
          </Field>
          <div className="grid items-start gap-3 sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[repeat(4,minmax(0,1fr))]">
            {groups.map((g) => (
              <fieldset key={g} className="min-w-0 rounded-control border border-line px-3 py-1.5">
                <legend className="px-1 text-[12px] font-bold uppercase tracking-wide text-faint">{g}</legend>
                {data.modules
                  .filter((m) => m.group === g)
                  .map((m) => (
                    <Checkbox
                      key={m.key}
                      label={needed.has(m.key) ? `${m.label} (needed)` : m.label}
                      checked={on.has(m.key)}
                      disabled={needed.has(m.key) && on.has(m.key)}
                      onChange={(e) => {
                        // Switching one on brings what it needs.
                        const requires = (MODULE_REQUIRES[m.key as ModuleKey] ?? []) as string[];
                        setForm({
                          ...value,
                          on: e.target.checked
                            ? [...new Set([...value.on, m.key, ...requires])]
                            : value.on.filter((x) => x !== m.key),
                        });
                      }}
                    />
                  ))}
              </fieldset>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={!form} onClick={() => setForm(null)}>
              Discard
            </Button>
            <Button type="submit" disabled={!form} loading={save.isPending}>
              Save
            </Button>
          </div>
        </form>
      </Panel>
    </>
  );
}
