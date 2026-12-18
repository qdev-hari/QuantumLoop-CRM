import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileSpreadsheet } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { errorMessage, upload } from "@/lib/api";
import { useLeadNames } from "@/lib/setup";

type ImportResult = { imported: number; skipped: number[]; message: string };

/** Upload a .csv or .xlsx of leads (SPEC 5.4). */
export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const names = useLeadNames();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useMutation({
    meta: { silent: true },
    mutationFn: (f: File) => {
      const form = new FormData();
      form.append("file", f);
      return upload<ImportResult>("/leads/import", form);
    },
    onSuccess: (r) => {
      setResult(r);
      setError(null);
      toast.success(r.message);
      for (const key of [["leads"], ["dashboard"], ["companies"]]) qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const reset = () => {
    setFile(null);
    setResult(null);
    setError(null);
    if (input.current) input.current.value = "";
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) reset();
      }}
    >
      <DialogContent
        title={`Import ${names.many}`}
        description="One per row. Required columns: name, phone, company_name. Other template columns are optional."
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!file) {
              setError("Please choose a CSV or Excel file to import.");
              return;
            }
            run.mutate(file);
          }}
        >
          <Field
            label="CSV or Excel file"
            required
            error={error}
            hint="Accepts .csv (UTF-8) and .xlsx, up to 12 MB."
          >
            {(p) => (
              <input
                {...p}
                ref={input}
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setResult(null);
                  setError(null);
                }}
                className="block w-full min-w-0 rounded-control border border-dashed border-line-strong bg-panel-tint px-3 py-3 text-[13.5px] text-soft file:mr-3 file:h-9 file:cursor-pointer file:rounded-control file:border-0 file:bg-primary file:px-3 file:text-[13px] file:font-semibold file:text-primary-ink"
              />
            )}
          </Field>
          <a
            href="/api/leads/import-template"
            download
            className="inline-flex items-center gap-1.5 justify-self-start text-[13.5px] font-semibold text-link hover:underline"
          >
            <FileSpreadsheet className="size-4" aria-hidden /> Download the import template (.xlsx)
          </a>
          <Reveal show={!!result}>
            <div
              role="status"
              className="flex gap-2.5 rounded-lg bg-success-soft p-3 text-[13.5px] text-success"
            >
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p className="min-w-0">{result?.message}</p>
            </div>
          </Reveal>
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              {result ? "Done" : "Cancel"}
            </Button>
            {result ? (
              <Button variant="secondary" onClick={reset}>
                Import another file
              </Button>
            ) : (
              <Button type="submit" loading={run.isPending}>
                Import
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
