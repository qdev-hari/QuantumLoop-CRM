// Cases from a spreadsheet: choose a file, see what is wrong before anything is saved, then import. Rows
// with problems come back as a file to correct and send again.
import { CheckCircle2, Download, FileSpreadsheet, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { saveFile } from "@/features/reports/reports-page";
import { errorMessage, upload } from "@/lib/api";
import { queryClient } from "@/lib/query";
import { useNames } from "@/lib/setup";
import { plural } from "@/lib/utils";

type Result = {
  total: number;
  good: number;
  failed: Array<{ line: number; problem: string; values: string[] }>;
  headers: string[];
  ignored: string[];
  saved: boolean;
};

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
function saveProblems(r: Result) {
  const lines = [
    ["Problem", ...r.headers],
    // The values go back exactly as they were sent, so the corrected file can be sent again.
    ...r.failed.map((f) => [f.problem, ...f.values]),
  ];
  saveFile(
    new Blob([`﻿${lines.map((l) => l.map(csvCell).join(",")).join("\r\n")}`], { type: "text/csv" }),
    "rows to correct.csv",
  );
}

export function ImportCases({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      {open && <ImportForm onClose={onClose} />}
    </Dialog>
  );
}

function ImportForm({ onClose }: { onClose: () => void }) {
  const names = useNames("case");
  const count = (n: number) => plural(n, names.one, names.many);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (f: File, commit: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", f);
      if (commit) form.set("commit", "1");
      const r = await upload<Result>("/cases/import", form);
      setResult(r);
      if (commit) {
        toast.success(`${count(r.good)} imported.`);
        queryClient.invalidateQueries({ queryKey: ["cases"] });
        queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      }
    } catch (err) {
      setResult(null);
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent
      title={`Import ${names.many}`}
      description="One per row, up to 1,000. Nothing is saved until you say so."
    >
      <div className="grid gap-4">
        {!result?.saved && (
          <Field label="CSV or Excel file" error={error}>
            {(p) => (
              <input
                {...p}
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setFile(f);
                  setResult(null);
                  if (f) void send(f, false);
                }}
                className="block w-full min-w-0 rounded-control border border-dashed border-line-strong bg-panel-tint px-3 py-3 text-[13.5px] text-soft file:mr-3 file:h-9 file:cursor-pointer file:rounded-control file:border-0 file:bg-primary file:px-3 file:text-[13px] file:font-semibold file:text-primary-ink"
              />
            )}
          </Field>
        )}
        {!result && (
          <a
            href="/api/cases/import-template"
            download
            className="inline-flex items-center gap-1.5 justify-self-start text-[13.5px] font-semibold text-link hover:underline"
          >
            <FileSpreadsheet className="size-4" aria-hidden /> Download the template
          </a>
        )}
        {busy && <p className="text-[13.5px] text-soft">{result ? "Importing…" : "Checking the file…"}</p>}
        {result && !busy && (
          <div className="grid gap-3" role="status">
            <p className="flex items-center gap-2 rounded-control bg-success-soft px-3 py-2 text-[14px] font-semibold text-success">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden />
              {result.saved
                ? `${count(result.good)} imported.`
                : `${result.good} of ${result.total} rows are ready.`}
            </p>
            {result.ignored.length > 0 && (
              <p className="text-[13px] text-soft">
                These columns are not in your setup, so they are left out: {result.ignored.join(", ")}.
              </p>
            )}
            {result.failed.length > 0 && (
              <div className="grid gap-2 rounded-control bg-warning-soft px-3 py-2.5 text-[13px] text-warning">
                <p className="flex items-center gap-2 font-semibold">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden />
                  {plural(result.failed.length, "row")} {result.saved ? "not imported" : "with a problem"}
                </p>
                <ul className="max-h-48 list-disc overflow-y-auto pl-5">
                  {result.failed.slice(0, 50).map((f) => (
                    <li key={f.line}>
                      Row {f.line}: {f.problem}
                    </li>
                  ))}
                </ul>
                <Button
                  size="sm"
                  variant="secondary"
                  className="justify-self-start"
                  onClick={() => saveProblems(result)}
                >
                  <Download /> Download these rows to correct
                </Button>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="secondary" size="lg" onClick={onClose} disabled={busy}>
            {result?.saved ? "Done" : "Cancel"}
          </Button>
          {result && !result.saved && result.good > 0 && file && (
            <Button size="lg" loading={busy} onClick={() => send(file, true)}>
              Import {count(result.good)}
            </Button>
          )}
        </DialogFooter>
      </div>
    </DialogContent>
  );
}
