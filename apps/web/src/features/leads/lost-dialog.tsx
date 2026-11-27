import { LOST_REASONS } from "@crm/shared/enums";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { type LeadDetail, leadFields, leadKeys, leadQuery, setKanbanStage } from "./queries";

/**
 * Moving a lead to Lost needs a reason, so it never goes through the stage endpoint (SPEC 5.2): it
 * saves the lead's full fields with stage Lost through PATCH /api/leads/:id.
 */
export function LostDialog({
  lead,
  onClose,
}: {
  lead: { id: number; name: string } | null;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const detail = useQuery({ ...leadQuery(lead?.id ?? 0), enabled: !!lead });

  useEffect(() => {
    if (lead) {
      setError(null);
      setReason("");
    }
  }, [lead?.id]);
  useEffect(() => {
    if (detail.data?.lead.lostReason) setReason(detail.data.lead.lostReason);
  }, [detail.data?.lead.lostReason]);

  const save = useOptimistic({
    mutationFn: (v: { id: number; reason: string; data: LeadDetail }) =>
      call(
        api.leads[":id"].$patch({
          param: { id: String(v.id) },
          json: { ...leadFields(v.data.lead), stage: "Lost", lostReason: v.reason },
        }),
      ),
    apply: (v) => [
      [["leads", "kanban"], setKanbanStage(v.id, "Lost")],
      [
        ["lead", v.id],
        (old: LeadDetail) => ({ ...old, lead: { ...old.lead, stage: "Lost", lostReason: v.reason } }),
      ],
    ],
    invalidate: (v) => [...leadKeys(v.id)],
    success: "Moved to Lost.",
  });

  return (
    <Dialog open={!!lead} onOpenChange={(o) => !o && onClose()}>
      {lead && (
        <DialogContent
          title={`Mark ${lead.name} as Lost`}
          description="Choose why this lead was lost."
          size="sm"
        >
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!reason) {
                setError("Choose a Lost reason.");
                return;
              }
              if (!detail.data) return;
              save.mutate({ id: lead.id, reason, data: detail.data });
              onClose();
            }}
          >
            <Field label="Lost reason" required error={error}>
              {(p) => (
                <Select
                  {...p}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setError(null);
                  }}
                  placeholder="Choose a reason"
                  options={LOST_REASONS}
                  autoFocus
                />
              )}
            </Field>
            {detail.isError && (
              <p className="text-[13px] font-semibold text-danger">Couldn't load this lead. Try again.</p>
            )}
            <DialogFooter>
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="danger" loading={detail.isPending} disabled={!detail.data}>
                Move to Lost
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
