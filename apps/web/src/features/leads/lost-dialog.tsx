import { offered, stageLabel } from "@crm/shared/records";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import { useLeadSetup } from "@/lib/setup";
import { type LeadDetail, leadKeys, setKanbanStage } from "./queries";

export type LostMove = { id: number; name: string; stage: string };

/** Moving a lead to a lost stage asks for one of the company's reasons first. */
export function LostDialog({ lead, onClose }: { lead: LostMove | null; onClose: () => void }) {
  const config = useLeadSetup();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    setReason("");
  }, [lead?.id, lead?.stage]);

  const save = useOptimistic({
    mutationFn: (v: LostMove & { reason: string }) =>
      call(
        api.leads[":id"].stage.$post({
          param: { id: String(v.id) },
          json: { stage: v.stage, lostReason: v.reason },
        }),
      ),
    apply: (v) => [
      [["leads", "kanban"], setKanbanStage(v.id, v.stage)],
      [
        ["lead", v.id],
        (old: LeadDetail) => ({ ...old, lead: { ...old.lead, stage: v.stage, lostReason: v.reason } }),
      ],
    ],
    invalidate: (v) => [...leadKeys(v.id)],
    success: (_r, v) => `Moved to ${stageLabel(config, v.stage)}.`,
  });
  const label = lead ? stageLabel(config, lead.stage) : "";

  return (
    <Dialog open={!!lead} onOpenChange={(o) => !o && onClose()}>
      {lead && (
        <DialogContent title={`Move ${lead.name} to ${label}`} description="Choose the reason." size="sm">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!reason) return setError("Choose a reason.");
              save.mutate({ ...lead, reason });
              onClose();
            }}
          >
            <Field label="Reason" required error={error}>
              {(p) => (
                <Select
                  {...p}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setError(null);
                  }}
                  placeholder="Choose a reason"
                  options={offered(config.lists.lostReasons, null)}
                  autoFocus
                />
              )}
            </Field>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="danger">
                Move to {label}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
