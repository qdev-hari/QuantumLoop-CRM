import { findField, isBlank } from "@crm/shared/records";
import { FieldText } from "@/features/customize/record-fields";
import { useLeadSetup } from "@/lib/setup";
import { cn } from "@/lib/utils";

/** The fields a company chose to show in the list, under a lead's name: "Loan type: Home". */
export function ExtraValues({ extra, className }: { extra: Record<string, unknown>; className?: string }) {
  const config = useLeadSetup();
  const shown = Object.entries(extra).filter(([key, value]) => findField(config, key) && !isBlank(value));
  if (!shown.length) return null;
  return (
    <p className={cn("relative flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-soft", className)}>
      {shown.map(([key, value]) => {
        const f = findField(config, key)!;
        return (
          <span key={key} className="inline-flex min-w-0 max-w-full items-center gap-1">
            <span className="shrink-0 text-faint">{f.label}:</span>
            <span className="truncate">
              <FieldText field={f} value={value} plain />
            </span>
          </span>
        );
      })}
    </p>
  );
}
