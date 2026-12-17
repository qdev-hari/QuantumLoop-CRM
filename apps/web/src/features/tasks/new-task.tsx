// The new-task form, with the fields the company set up. Used by the task pages and on a case.
import { type FieldDef, firstStage, type RecordConfig, stagesOf } from "@crm/shared/records";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/field";
import {
  FieldInput,
  type FormValues,
  focusFirstProblem,
  formProblems,
  readField,
  withField,
} from "@/features/customize/record-fields";
import { ApiError, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useNames, useSetup } from "@/lib/setup";
import { directoryQuery, taskProjectsQuery, useCreateTask } from "./api";
import { CasePicker, type PickedCase } from "./case-picker";

export type TaskPreset = {
  title?: string;
  status?: string;
  dueDate?: string;
  projectId?: number | null;
  /** Adding it to this case, which can't be changed here. */
  about?: PickedCase;
  assigneeId?: number | null;
  /** Whom it may be given to; everyone when left out. */
  people?: Array<{ id: number; name: string }>;
};

/** Asked when adding. The rest are filled in on the task itself. */
const ASKED = ["priority", "dueDate", "description"];
const asked = (config: RecordConfig): FieldDef[] =>
  config.fields.filter((f) => !f.hidden && (!f.builtIn || ASKED.includes(f.key)));
/** Is a name enough to add one? */
export const needsForm = (config: RecordConfig) => asked(config).some((f) => f.required);

export function NewTaskDialog({ preset, onClose }: { preset: TaskPreset | null; onClose: () => void }) {
  const names = useNames("task");
  return (
    <Dialog open={!!preset} onOpenChange={(o) => !o && onClose()}>
      {preset && (
        <DialogContent
          title={preset.about ? `New ${names.one} for ${preset.about.number}` : `New ${names.one}`}
        >
          <NewTaskForm preset={preset} onClose={onClose} />
        </DialogContent>
      )}
    </Dialog>
  );
}

type Values = FormValues & { dueDate: string; priority: string; description: string };

/**
 * Mounted afresh each time the dialog opens, so the fields always start from the preset. (Resetting in
 * onOpenAutoFocus does not work: the autofocused input already holds focus, so Radix never fires it.)
 */
function NewTaskForm({ preset, onClose }: { preset: TaskPreset; onClose: () => void }) {
  const me = useMe();
  const config = useSetup("task");
  const names = useNames("task");
  const caseNames = useNames("case");
  const projectNames = useNames("project");
  const [title, setTitle] = useState(preset.title ?? "");
  const [status, setStatus] = useState(preset.status ?? firstStage(config));
  const [assignee, setAssignee] = useState(preset.assigneeId ? String(preset.assigneeId) : "");
  const [projectId, setProjectId] = useState(preset.projectId ? String(preset.projectId) : "");
  const [about, setAbout] = useState<PickedCase | null>(preset.about ?? null);
  const [values, setValues] = useState<Values>({
    dueDate: preset.dueDate ?? "",
    priority: "",
    description: "",
    custom: {},
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { data: directory } = useQuery({ ...directoryQuery, enabled: !preset.people });
  const { data: projects } = useQuery(taskProjectsQuery);
  const create = useCreateTask();
  const people = preset.people ?? directory?.users ?? [];
  const starts = [...stagesOf(config, "open"), ...stagesOf(config, "won")];

  const submit = () => {
    const found = formProblems("task", config, values, true);
    if (!title.trim()) found.title = "Enter a name.";
    setErrors(found);
    if (Object.keys(found).length) return focusFirstProblem();
    create.mutate(
      {
        title: title.trim(),
        status,
        dueDate: values.dueDate || null,
        projectId: projectId && !about ? Number(projectId) : null,
        caseId: about?.id ?? null,
        priority: values.priority || null,
        description: values.description,
        custom: values.custom,
        assigneeIds: assignee ? [Number(assignee)] : [],
      },
      {
        onSuccess: onClose,
        onError: (err) => setErrors((err instanceof ApiError && err.fields) || { form: errorMessage(err) }),
      },
    );
  };

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <Field label={`${names.One} name`} error={errors.title} required>
        {(p) => (
          <Input
            {...p}
            value={title}
            maxLength={200}
            autoFocus
            autoComplete="off"
            onChange={(e) => setTitle(e.target.value)}
          />
        )}
      </Field>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
        <Field label="Status">
          {(p) => (
            <Select
              {...p}
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              options={config.stages
                .filter((s) => starts.includes(s.key))
                .map((s) => ({ value: s.key, label: s.label }))}
            />
          )}
        </Field>
        <Field label="Give to">
          {(p) => (
            <Select
              {...p}
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
              options={[
                { value: "", label: "Nobody yet" },
                ...people.map((u) => ({
                  value: String(u.id),
                  label: u.id === me.id ? `${u.name} (you)` : u.name,
                })),
              ]}
            />
          )}
        </Field>
        {asked(config).map((f) => (
          <FieldInput
            key={f.key}
            record="task"
            // The picture-dropping hint is about the task's own page.
            field={f.key === "description" ? { ...f, hint: "" } : f}
            value={readField(values, f.key)}
            onChange={(v) => setValues((old) => withField(old, f, v))}
            error={errors[f.key]}
            className={f.type === "long_text" || f.type === "multi_choice" ? "sm:col-span-2" : undefined}
          />
        ))}
        {!preset.about && me.modules.includes("cases") && (
          <Field
            label={caseNames.One}
            hint={`Whoever gets the ${names.one} can then open it.`}
            className="sm:col-span-2"
          >
            {() => <CasePicker value={about} onChange={setAbout} />}
          </Field>
        )}
        {!!projects?.items.length && !about && (
          <Field label={projectNames.One} className="sm:col-span-2">
            {(p) => (
              <Select
                {...p}
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                options={[
                  { value: "", label: `No ${projectNames.one}` },
                  ...projects.items.map((x) => ({ value: String(x.id), label: x.name })),
                ]}
              />
            )}
          </Field>
        )}
      </div>
      {errors.form && (
        <p role="alert" className="text-[13px] font-semibold text-danger">
          {errors.form}
        </p>
      )}
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={create.isPending}>
          Create {names.one}
        </Button>
      </DialogFooter>
    </form>
  );
}
