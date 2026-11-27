import { Button } from "./button";
import { create } from "./confirm-store";
import { Dialog, DialogContent, DialogFooter } from "./dialog";

/** Renders the single app-wide confirmation dialog; call confirmAction() from anywhere. */
const useConfirmState = () => create.useState();

export function ConfirmHost() {
  const state = useConfirmState();
  return (
    <Dialog open={!!state} onOpenChange={(open) => !open && create.resolve(false)}>
      {state && (
        <DialogContent title={state.title} description={state.description} size="sm">
          {state.body}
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
        </DialogContent>
      )}
    </Dialog>
  );
}

export const confirmAction = create.ask;
