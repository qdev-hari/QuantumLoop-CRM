import { Link } from "@tanstack/react-router";
import { SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, Panel } from "@/components/ui/display";
import { errorMessage } from "@/lib/api";

/** Error screen for a detail route whose record can't be loaded (missing, or not visible). */
export function RouteError({
  error,
  backTo,
  backLabel,
}: {
  error: unknown;
  backTo: "/leads" | "/contacts" | "/cases";
  backLabel: string;
}) {
  return (
    <Panel className="mt-6">
      <EmptyState
        icon={<SearchX />}
        title="We couldn't open this page"
        action={
          <Button asChild variant="secondary">
            <Link to={backTo}>{backLabel}</Link>
          </Button>
        }
      >
        {errorMessage(error)}
      </EmptyState>
    </Panel>
  );
}
