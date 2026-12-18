import { Check, Undo2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Field, Textarea } from "@/components/ui/field";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import type { VisitDetail } from "./api";

/** Manager review: accept, or return for correction with a required comment (SPEC 8.3). */
export function ReviewPanel({ detail }: { detail: VisitDetail }) {
  const id = detail.visit.id;
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");

  const review = useOptimistic({
    mutationFn: (action: "accept" | "return") =>
      call(api.field.visits[":id"].review.$post({ param: { id: String(id) }, json: { action, comment } })),
    apply: (action) => [
      [
        ["field", "visit", id],
        (old: VisitDetail) => ({
          ...old,
          visit: {
            ...old.visit,
            status: action === "accept" ? "completed" : "needs_correction",
            reviewStatus: action === "accept" ? "accepted" : "returned",
            reviewComment: comment,
            reviewedAt: new Date().toISOString(),
          },
          can: { ...old.can, review: false },
        }),
      ],
    ],
    invalidate: [["field"]],
    success: (r) => r.message,
  });

  return (
    <Panel className="border-transparent">
      <PanelHeader
        title="Manager review"
        description="Check the report and photos, then accept the visit or send it back with a comment."
      />
      <form
        className="grid gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          review.mutate("accept");
        }}
      >
        <Field label="Review comment" hint="Required when returning for correction." error={error}>
          {(p) => (
            <Textarea
              {...p}
              rows={3}
              placeholder="What needs to change?"
              value={comment}
              onChange={(e) => {
                setComment(e.target.value);
                if (error) setError("");
              }}
            />
          )}
        </Field>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            type="submit"
            size="lg"
            loading={review.isPending && review.variables === "accept"}
            disabled={review.isPending}
          >
            <Check /> Accept visit
          </Button>
          <Button
            size="lg"
            variant="danger"
            disabled={review.isPending}
            loading={review.isPending && review.variables === "return"}
            onClick={() => {
              if (!comment.trim()) {
                setError("Enter a correction comment before returning the visit.");
                return;
              }
              review.mutate("return");
            }}
          >
            <Undo2 /> Return for correction
          </Button>
        </div>
      </form>
    </Panel>
  );
}
