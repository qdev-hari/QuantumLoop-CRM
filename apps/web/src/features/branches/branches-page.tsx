import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { MapPin, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, EmptyState, Panel } from "@/components/ui/display";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/field";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { plural } from "@/lib/utils";

const fetchBranches = () => call(api.branches.$get());
export const branchesQuery = queryOptions({ queryKey: ["branches"], queryFn: fetchBranches });
export type Branch = Awaited<ReturnType<typeof fetchBranches>>["branches"][number];

export function BranchesPage() {
  const { data } = useSuspenseQuery(branchesQuery);
  const [editing, setEditing] = useState<Branch | "new" | null>(null);
  // Regions are typed freely, so "andhra" and "Andhra" are shown, and treated, as one.
  const regions = new Map<string, { name: string; list: Branch[] }>();
  for (const b of data.branches) {
    const group = regions.get(b.region.toLowerCase()) ?? { name: b.region, list: [] };
    group.list.push(b);
    regions.set(b.region.toLowerCase(), group);
  }
  const groups = [...regions.values()].sort((a, b) =>
    a.name && b.name ? a.name.localeCompare(b.name) : a.name ? -1 : 1,
  );
  return (
    <>
      <PageHeader
        title="Branches"
        subtitle="Put people in branches on the Users page. Roles can then reach a branch or a whole region."
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus /> Add branch
          </Button>
        }
      />
      {!data.branches.length && (
        <Panel>
          <EmptyState icon={<MapPin />} title="No branches yet">
            You only need them if managers should each see just their own people. Once someone is in a branch,
            they no longer see other branches' tasks and Team Work.
          </EmptyState>
        </Panel>
      )}
      <div className="grid gap-4">
        {groups.map((g) => (
          <Panel key={g.name.toLowerCase()} className="overflow-hidden">
            <h2 className="border-b border-line px-4 py-2.5 text-[14px] font-bold">
              {g.name || "No region"}
            </h2>
            <ul className="divide-y divide-line">
              {g.list.map((b) => (
                <li key={b.id} className="flex min-w-0 items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 font-semibold">
                      {b.name}
                      {b.closed && <Badge tone="danger">Closed</Badge>}
                    </p>
                    <p className="break-words text-[13px] text-soft">
                      {[plural(b.people, "person", "people"), b.address].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => setEditing(b)}>
                    <Pencil /> Edit
                  </Button>
                </li>
              ))}
            </ul>
          </Panel>
        ))}
      </div>
      {editing && (
        <BranchDialog
          branch={editing === "new" ? null : editing}
          regions={groups.map((g) => g.name).filter(Boolean)}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function BranchDialog({
  branch,
  regions,
  onClose,
}: {
  branch: Branch | null;
  regions: string[];
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    name: branch?.name ?? "",
    region: branch?.region ?? "",
    address: branch?.address ?? "",
    closed: branch?.closed ?? false,
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useOptimistic({
    mutationFn: async (): Promise<{ message: string }> => {
      const { closed, ...json } = form;
      return branch
        ? call(api.branches[":id"].$patch({ param: { id: String(branch.id) }, json: { ...json, closed } }))
        : call(api.branches.$post({ json }));
    },
    invalidate: [["branches"], ["users"], ["me"]],
    success: (r) => r.message,
    onSuccess: onClose,
    silent: true,
  });
  const fields = save.error instanceof ApiError ? save.error.fields : undefined;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={branch ? `Edit ${branch.name}` : "Add branch"} size="sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Name" error={fields?.name} required>
            {(p) => (
              <Input
                {...p}
                value={form.name}
                maxLength={80}
                onChange={(e) => set({ name: e.target.value })}
                autoFocus
                required
              />
            )}
          </Field>
          <Field label="Region" hint="Branches with the same region belong together.">
            {(p) => (
              <>
                <Input
                  {...p}
                  value={form.region}
                  maxLength={80}
                  list="regions"
                  onChange={(e) => set({ region: e.target.value })}
                />
                <datalist id="regions">
                  {regions.map((r) => (
                    <option key={r} value={r} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
          <Field label="Address">
            {(p) => (
              <Textarea
                {...p}
                value={form.address}
                maxLength={500}
                onChange={(e) => set({ address: e.target.value })}
              />
            )}
          </Field>
          {branch && (
            <Checkbox
              label="Closed: keep its history, take nobody new"
              checked={form.closed}
              onChange={(e) => set({ closed: e.target.checked })}
            />
          )}
          {save.isError && !fields && (
            <p className="text-[13px] font-semibold text-danger" role="alert">
              {errorMessage(save.error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              {branch ? "Save" : "Add branch"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
