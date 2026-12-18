import { ROLE_LABELS, type Role } from "@crm/shared/enums";
import { findField, firstStage, movesFrom, offered } from "@crm/shared/records";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { FadeIn } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Avatar, Badge, Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select } from "@/components/ui/field";
import { focusFirstProblem, formProblems, RecordSections } from "@/features/customize/record-fields";
import { ApiError, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { useOptimistic } from "@/lib/query";
import { useMover, useNames, useSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { ClientPicker } from "./client-picker";
import { DeliverablesSelect, ProjectTypeSelect } from "./option-fields";
import {
  createProject,
  type ProjectDetail,
  type ProjectInput,
  projectFormOptionsQuery,
  updateProject,
} from "./queries";

type Props = { mode: "new"; leadId?: number } | { mode: "edit"; detail: ProjectDetail };

export function ProjectFormPage(props: Props) {
  const me = useMe();
  const navigate = useNavigate();
  const { data: options } = useSuspenseQuery(projectFormOptionsQuery);
  const config = useSetup("project");
  const names = useNames("project");
  const leadNames = useNames("lead");
  const mover = useMover("project");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const editing = props.mode === "edit" ? props.detail : null;

  const [form, setForm] = useState<ProjectInput>(() => {
    if (editing) {
      const p = editing.project;
      return {
        name: p.name,
        projectType: p.projectType ?? "",
        deliverables: p.deliverables,
        status: p.status,
        priority: p.priority,
        projectManagerId: p.projectManagerId,
        companyId: p.companyId,
        budget: p.budget === null ? "" : String(p.budget),
        startDate: p.startDate ?? "",
        targetDate: p.targetDate ?? "",
        description: p.description ?? "",
        memberIds: editing.members.map((m) => m.id),
        custom: { ...p.custom },
      };
    }
    const leadId =
      props.mode === "new" && options.wonLeads.some((l) => l.id === props.leadId) ? props.leadId! : null;
    const lead = options.wonLeads.find((l) => l.id === leadId);
    return {
      name: "",
      projectType: "",
      deliverables: [],
      status: firstStage(config),
      // The middle of the usual three, where the company still offers it.
      priority: offered(findField(config, "priority")!.options, null).some((o) => o.value === "Medium")
        ? "Medium"
        : "",
      projectManagerId: me.id,
      companyId: lead?.companyId ?? null,
      leadId,
      budget: "",
      startDate: "",
      targetDate: "",
      description: "",
      memberIds: [me.id],
      custom: {},
    };
  });
  const set = <K extends keyof ProjectInput>(key: K, value: ProjectInput[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const lead = options.wonLeads.find((l) => l.id === form.leadId);
  const companyLocked = !!lead?.companyId;
  const dateError =
    form.startDate && form.targetDate && form.targetDate < form.startDate
      ? "Choose a target date on or after the start date."
      : null;

  const save = useOptimistic({
    mutationFn: async (input: ProjectInput) => {
      if (editing) {
        const { leadId: _ignored, ...rest } = input;
        await updateProject(editing.project.id, rest);
        return { id: editing.project.id, message: "Project updated." };
      }
      return createProject(input);
    },
    invalidate: [["projects"]],
    silent: true,
    success: (r) => r.message,
    onSuccess: (r) => navigate({ to: "/projects/$id", params: { id: String(r.id) } }),
  });

  const cancel = editing ? (
    <Button asChild variant="secondary">
      <Link to="/projects/$id" params={{ id: String(editing.project.id) }}>
        Cancel
      </Link>
    </Button>
  ) : (
    <Button asChild variant="secondary">
      <Link to="/projects" search={{}}>
        Cancel
      </Link>
    </Button>
  );

  return (
    <>
      <PageHeader
        title={editing ? `Edit ${names.one}` : `New ${names.one}`}
        subtitle="Say who the work is for and what kind of work it is. Leave the client as internal for our own projects."
        actions={cancel}
      />
      <FadeIn>
        <form
          className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const found = formProblems("project", config, form, !editing);
            if (!form.name.trim()) found.name = "Enter a name.";
            setErrors(found);
            if (Object.keys(found).length) return focusFirstProblem();
            if (dateError) return;
            save.mutate(
              { ...form, companyId: companyLocked ? (lead?.companyId ?? null) : form.companyId },
              {
                onError: (err) =>
                  setErrors((err instanceof ApiError && err.fields) || { form: errorMessage(err) }),
              },
            );
          }}
        >
          <Panel>
            <PanelHeader title="Details" />
            <div className="grid gap-4 p-4">
              <FormGrid cols={2}>
                <Field label={`${names.One} name`} error={errors.name} required className="sm:col-span-2">
                  {(p) => (
                    <Input
                      {...p}
                      value={form.name}
                      onChange={(e) => set("name", e.target.value)}
                      maxLength={200}
                      autoFocus={!editing}
                    />
                  )}
                </Field>
                {!editing && me.modules.includes("leads") && (
                  <Field
                    label={`${leadNames.One} (optional)`}
                    hint="One that was won sets the client to its company."
                  >
                    {(p) => (
                      <Select
                        {...p}
                        value={form.leadId ?? ""}
                        onChange={(e) => {
                          const id = e.target.value ? Number(e.target.value) : null;
                          const chosen = options.wonLeads.find((l) => l.id === id);
                          setForm((f) => ({ ...f, leadId: id, companyId: chosen?.companyId ?? f.companyId }));
                        }}
                        placeholder={`No linked ${leadNames.one}`}
                        options={options.wonLeads.map((l) => ({
                          value: l.id,
                          label: `${l.companyName ?? "No company"} · ${l.name}`,
                        }))}
                      />
                    )}
                  </Field>
                )}
                <Field
                  label="Client company"
                  hint={
                    companyLocked ? "Set by the linked lead." : "Type to find a company or add a new one."
                  }
                >
                  {(p) => (
                    <ClientPicker
                      id={p.id}
                      disabled={companyLocked}
                      value={(companyLocked ? lead?.companyId : form.companyId) ?? null}
                      companies={options.companies}
                      onChange={(companyId) => set("companyId", companyId)}
                    />
                  )}
                </Field>
                <Field label="Status">
                  {(p) => (
                    <Select
                      {...p}
                      value={form.status}
                      onChange={(e) => set("status", e.target.value)}
                      options={(editing
                        ? movesFrom(config, editing.project.status, mover)
                        : config.stages
                      ).map((s) => ({ value: s.key, label: s.label }))}
                    />
                  )}
                </Field>
              </FormGrid>
              <RecordSections
                type="project"
                config={config}
                values={form}
                onChange={setForm}
                errors={{ ...errors, ...(dateError ? { targetDate: dateError } : {}) }}
                adding={!editing}
                cols={2}
                render={{
                  projectType: ({ field, value, onChange, error }) => (
                    <Field label={field.label} required={field.required} error={error}>
                      {(p) => (
                        <ProjectTypeSelect
                          {...p}
                          options={field.options}
                          value={String(value ?? "")}
                          onChange={onChange}
                        />
                      )}
                    </Field>
                  ),
                  deliverables: ({ field, value, onChange, error }) => (
                    <Field label={field.label} required={field.required} error={error}>
                      {(p) => (
                        <DeliverablesSelect
                          {...p}
                          options={field.options}
                          value={value as string[]}
                          onChange={onChange}
                        />
                      )}
                    </Field>
                  ),
                }}
              />
            </div>
          </Panel>

          <div className="grid gap-4">
            <TeamPicker
              users={options.users}
              ownerId={form.projectManagerId}
              value={form.memberIds}
              onChange={(ids) => set("memberIds", ids)}
              onOwner={(id) =>
                setForm((f) => ({
                  ...f,
                  projectManagerId: id,
                  memberIds: f.memberIds?.includes(id) ? f.memberIds : [...(f.memberIds ?? []), id],
                }))
              }
            />
            {errors.form && (
              <p role="alert" className="text-[13px] font-semibold text-danger">
                {errors.form}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              {cancel}
              <Button type="submit" loading={save.isPending} disabled={!!dateError || !form.projectManagerId}>
                {editing ? "Save changes" : `Create ${names.one}`}
              </Button>
            </div>
          </div>
        </form>
      </FadeIn>
    </>
  );
}

/**
 * Everyone assigned to the project, in one list: tick the people, and mark one of them as the
 * owner (who can edit the project and its team). The owner is always assigned.
 */
function TeamPicker({
  users,
  ownerId,
  value,
  onChange,
  onOwner,
}: {
  users: Array<{ id: number; name: string; role: string }>;
  ownerId: number | null;
  value: number[] | undefined;
  onChange: (ids: number[]) => void;
  onOwner: (id: number) => void;
}) {
  const [term, setTerm] = useState("");
  const ids = value ?? [];
  const chosen = useMemo(() => new Set([...(value ?? []), ...(ownerId ? [ownerId] : [])]), [value, ownerId]);
  const shown = users.filter((u) => u.name.toLowerCase().includes(term.trim().toLowerCase()));
  return (
    <Panel>
      <PanelHeader
        title="Assigned to"
        description="Tick everyone who works on this project. One of them is the owner, who can edit the project and its team."
        actions={
          <span className="tabular text-[13px] font-semibold text-soft">
            {chosen.size} {chosen.size === 1 ? "person" : "people"}
          </span>
        }
      />
      <div className="grid gap-2 p-4">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
            aria-hidden
          />
          <Input
            aria-label="Search people"
            placeholder="Search people"
            className="pl-9"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </div>
        <ul
          className="grid max-h-96 gap-0.5 overflow-y-auto overscroll-contain pr-1"
          aria-label="People assigned to the project"
        >
          {shown.map((u) => {
            const isOwner = u.id === ownerId;
            const assigned = chosen.has(u.id);
            return (
              <li
                key={u.id}
                // In a narrow column the owner control drops below the name instead of squeezing it.
                className="flex min-h-11 min-w-0 flex-wrap items-center justify-end gap-x-2 rounded-md pb-1 pr-1 transition-colors hover:bg-panel-tint"
              >
                <label
                  className={cn(
                    "flex min-h-11 min-w-[11rem] flex-1 items-center gap-3 px-2",
                    isOwner ? "cursor-default" : "cursor-pointer",
                  )}
                  title={
                    isOwner ? "The owner is always assigned. Make someone else the owner first." : undefined
                  }
                >
                  <Checkbox
                    checked={assigned}
                    disabled={isOwner}
                    onChange={(e) =>
                      onChange(e.target.checked ? [...ids, u.id] : ids.filter((id) => id !== u.id))
                    }
                  />
                  <Avatar name={u.name} id={u.id} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold">{u.name}</span>
                    <span className="block truncate text-[12px] text-faint">
                      {ROLE_LABELS[u.role as Role] ?? u.role}
                    </span>
                  </span>
                </label>
                {isOwner ? (
                  <Badge tone="accent">Owner</Badge>
                ) : (
                  assigned && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="shrink-0"
                      aria-label={`Make ${u.name} the project owner`}
                      onClick={() => onOwner(u.id)}
                    >
                      Make owner
                    </Button>
                  )
                )}
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="px-2 py-3 text-[13px] text-faint">No one matches “{term}”.</li>
          )}
        </ul>
        {!ownerId && (
          <p className="text-[12.5px] font-medium text-danger" role="alert">
            Choose an owner for the project.
          </p>
        )}
      </div>
    </Panel>
  );
}
