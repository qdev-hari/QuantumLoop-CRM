// Announcements: a message at the top of the CRM, for every company or for some.
import { useQuery } from "@tanstack/react-query";
import { Megaphone, MoreHorizontal, Pencil, Plus, Square, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/shell-frame";
import { AnimatedList, ListItem } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, EmptyState, Panel } from "@/components/ui/display";
import { Checkbox, Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { ApiError, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { cn } from "@/lib/utils";
import { type AnnouncementRow, announcementsQuery, PLATFORM, platform, tenantsQuery } from "./api";
import { LoadingRows, when } from "./bits";

type Row = AnnouncementRow;

function stateOf(a: Row, now = Date.now()) {
  if (Date.parse(a.startsAt) > now) return { label: "Scheduled", tone: "blue" as const };
  if (a.endsAt && Date.parse(a.endsAt) <= now) return { label: "Ended", tone: "neutral" as const };
  return { label: "Showing", tone: "success" as const };
}

export function Announcements() {
  const { data, error } = useQuery(announcementsQuery);
  const { data: tenants } = useQuery(tenantsQuery);
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const end = useOptimistic({
    mutationFn: (id: number) => call(platform.announcements[":id"].end.$post({ param: { id: String(id) } })),
    invalidate: PLATFORM,
    success: (r) => r.message,
  });
  const names = new Map((tenants?.tenants ?? []).map((t) => [t.id, t.name]));
  return (
    <>
      <PageHeader
        title="Announcements"
        subtitle="Shown in a band at the top of the CRM, such as planned downtime. People can hide one; a new one shows again."
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus /> New announcement
          </Button>
        }
      />
      <Panel className="overflow-hidden">
        {error ? (
          <EmptyState title="The announcements could not be loaded">{errorMessage(error)}</EmptyState>
        ) : !data ? (
          <LoadingRows />
        ) : !data.announcements.length ? (
          <EmptyState
            icon={<Megaphone />}
            title="No announcements yet"
            action={
              <Button onClick={() => setEditing("new")}>
                <Plus /> New announcement
              </Button>
            }
          />
        ) : (
          <AnimatedList className="divide-y divide-line">
            {data.announcements.map((a) => {
              const s = stateOf(a);
              const warn = a.tone === "warning";
              const Icon = warn ? TriangleAlert : Megaphone;
              return (
                <ListItem key={a.id} className="flex min-w-0 items-start gap-3 px-4 py-3">
                  <span
                    className={cn(
                      "grid size-9 shrink-0 place-items-center rounded-lg [&_svg]:size-4",
                      warn ? "bg-warning-soft text-warning" : "bg-accent-soft text-accent",
                    )}
                    aria-hidden
                  >
                    <Icon />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="min-w-0 break-words font-bold">{a.title}</span>
                      <Badge tone={s.tone}>{s.label}</Badge>
                    </p>
                    {a.body && <p className="whitespace-pre-line break-words text-[13.5px]">{a.body}</p>}
                    <p className="mt-0.5 text-[12.5px] text-soft">
                      {when(a.startsAt)}
                      {a.endsAt ? ` to ${when(a.endsAt)}` : ", until taken down"} ·{" "}
                      {a.tenantIds
                        ? a.tenantIds.map((id) => names.get(id) ?? `#${id}`).join(", ")
                        : "every company"}{" "}
                      · by {a.createdBy}
                    </p>
                  </div>
                  {s.label !== "Ended" && (
                    <Menu>
                      <MenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${a.title}`}>
                          <MoreHorizontal />
                        </Button>
                      </MenuTrigger>
                      <MenuContent>
                        <MenuItem onSelect={() => setEditing(a)}>
                          <Pencil /> Edit
                        </MenuItem>
                        <MenuItem onSelect={() => end.mutate(a.id)}>
                          <Square /> Take down
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  )}
                </ListItem>
              );
            })}
          </AnimatedList>
        )}
      </Panel>
      {editing && (
        <AnnouncementDialog row={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

/** "2026-12-18T10:30" in IST, for a datetime-local box. */
const local = (iso: string | null) =>
  iso ? new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 16) : "";
const fromLocal = (v: string) => (v ? new Date(`${v}:00+05:30`).toISOString() : null);

function AnnouncementDialog({ row, onClose }: { row: Row | null; onClose: () => void }) {
  const { data: tenants } = useQuery(tenantsQuery);
  const [form, setForm] = useState({
    title: row?.title ?? "",
    body: row?.body ?? "",
    tone: (row?.tone ?? "info") as "info" | "warning",
    startsAt: local(row?.startsAt ?? null),
    endsAt: local(row?.endsAt ?? null),
    everyone: !row?.tenantIds,
    tenantIds: new Set(row?.tenantIds ?? []),
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useOptimistic({
    mutationFn: () => {
      const json = {
        title: form.title,
        body: form.body,
        tone: form.tone,
        startsAt: fromLocal(form.startsAt),
        endsAt: fromLocal(form.endsAt),
        tenantIds: form.everyone ? null : [...form.tenantIds],
      };
      return row
        ? call(platform.announcements[":id"].$put({ param: { id: String(row.id) }, json }))
        : call(platform.announcements.$post({ json }));
    },
    invalidate: PLATFORM,
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
  const fields = save.error instanceof ApiError ? (save.error.fields ?? {}) : {};
  const toggle = (id: number) => {
    const next = new Set(form.tenantIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    set({ tenantIds: next });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={row ? "Edit announcement" : "New announcement"} size="md">
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          <Field label="Title" error={fields.title} required>
            {(p) => (
              <Input
                {...p}
                value={form.title}
                maxLength={150}
                onChange={(e) => set({ title: e.target.value })}
                autoFocus
              />
            )}
          </Field>
          <Field label="More detail" hint="Optional.">
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={form.body}
                maxLength={2000}
                onChange={(e) => set({ body: e.target.value })}
              />
            )}
          </Field>
          <FormGrid className="items-start">
            <Field label="Kind">
              {(p) => (
                <Select
                  {...p}
                  value={form.tone}
                  onChange={(e) => set({ tone: e.target.value as "info" | "warning" })}
                  options={[
                    { value: "info", label: "News" },
                    { value: "warning", label: "Warning, such as downtime" },
                  ]}
                />
              )}
            </Field>
            <span />
            <Field label="Show from" hint="Blank: now. India time.">
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={form.startsAt}
                  onChange={(e) => set({ startsAt: e.target.value })}
                />
              )}
            </Field>
            <Field label="Until" hint="Blank: until taken down." error={fields.endsAt}>
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={form.endsAt}
                  onChange={(e) => set({ endsAt: e.target.value })}
                />
              )}
            </Field>
          </FormGrid>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-[13px] font-semibold">Who sees it</legend>
            <Checkbox
              checked={form.everyone}
              onChange={(e) => set({ everyone: e.target.checked })}
              label="Every company"
            />
            {!form.everyone && (
              <div className="ml-6 grid max-h-48 gap-0.5 overflow-y-auto">
                {(tenants?.tenants ?? [])
                  .filter((t) => t.status === "active")
                  .map((t) => (
                    <Checkbox
                      key={t.id}
                      checked={form.tenantIds.has(t.id)}
                      onChange={() => toggle(t.id)}
                      label={t.name}
                    />
                  ))}
              </div>
            )}
            {fields.tenantIds && <p className="text-[13px] text-danger">{fields.tenantIds}</p>}
          </fieldset>
          {save.isError && !Object.keys(fields).length && (
            <p className="text-[13px] font-semibold text-danger">{errorMessage(save.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {row ? "Save" : "Announce"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
