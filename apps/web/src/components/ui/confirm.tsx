import { useState } from "react";
import { Button } from "./button";
import { create } from "./confirm-store";
import { Dialog, DialogContent, DialogFooter } from "./dialog";
import { Field, Input } from "./field";

/** Renders the single app-wide confirmation dialog; call confirmAction() from anywhere. */
const useConfirmState = () => create.useState();

export function ConfirmHost() {
  const state = useConfirmState();
  return (
    <Dialog open={!!state} onOpenChange={(open) => !open && create.resolve(false)}>
      {state && (
        <DialogContent title={state.title} description={state.description} size="sm">
          {state.body}
          {state.reason ? (
            <ReasonForm key={state.title} {...state} label={state.reason.label} />
          ) : (
            <DialogFooter>
              <Button variant="secondary" onClick={() => create.resolve(false)}>
                Cancel
              </Button>
              <Button
                variant={state.danger ? "danger" : "primary"}
                onClick={() => create.resolve(true)}
                autoFocus
              >
                {state.confirmLabel ?? "Confirm"}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

function ReasonForm({
  label,
  danger,
  confirmLabel,
}: {
  label: string;
  danger?: boolean;
  confirmLabel?: string;
}) {
  const [text, setText] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        // Shown over a page that may have a form of its own.
        e.stopPropagation();
        if (text.trim()) create.resolve(true, text.trim());
      }}
    >
      <Field label={label} required>
        {(p) => (
          <Input {...p} value={text} maxLength={500} autoFocus onChange={(e) => setText(e.target.value)} />
        )}
      </Field>
      <DialogFooter>
        <Button variant="secondary" onClick={() => create.resolve(false)}>
          Back
        </Button>
        <Button type="submit" variant={danger ? "danger" : "primary"} disabled={!text.trim()}>
          {confirmLabel ?? "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export const confirmAction = create.ask;
export const askReason = create.askReason;
