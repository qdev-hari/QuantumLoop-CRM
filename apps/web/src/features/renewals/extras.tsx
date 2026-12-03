import { addMonths, renewalCycleLabel, renewalTypeLabel } from "@crm/shared/renewals";
import { addDays } from "@crm/shared/time";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  Mail,
  MessageCircle,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Badge, Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox, Field, Textarea } from "@/components/ui/field";
import { api, call, errorMessage, upload } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { cn, formatDay, formatMoney } from "@/lib/utils";
import { RENEWALS_KEY, type Renewal } from "./queries";
import { RenewalRow } from "./renewals-page";

// ---------- import ----------

type ImportResult = {
  rows: Array<{
    line: number;
    client: string;
    service: string;
    type: string | null;
    nextDue: string | null;
    clientPrice: number | null;
    error: string | null;
    newCompany: boolean;
  }>;
  summary: { total: number; valid: number; invalid: number; newCompanies: string[] };
  imported: number;
};

/** Load many services from a spreadsheet: the file is checked and shown before anything is saved. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [createCompanies, setCreateCompanies] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<"check" | "import" | null>(null);

  const send = async (f: File, create: boolean, commit: boolean) => {
    setBusy(commit ? "import" : "check");
    try {
      const form = new FormData();
      form.set("file", f);
      if (create) form.set("createCompanies", "1");
      if (commit) form.set("commit", "1");
      const r = await upload<ImportResult>("/renewals/import", form);
      if (commit) {
        toast.success(`${r.imported} ${r.imported === 1 ? "service" : "services"} imported.`);
        qc.invalidateQueries({ queryKey: [...RENEWALS_KEY] });
        qc.invalidateQueries({ queryKey: ["companies"] });
        onClose();
      } else setResult(r);
    } catch (err) {
      toast.error(errorMessage(err));
      if (!commit) setResult(null);
    } finally {
      setBusy(null);
    }
  };
  const choose = (f: File | undefined) => {
    if (!f) return;
    setFile(f);
    send(f, createCompanies, false);
  };
  const problems = result?.rows.filter((r) => r.error) ?? [];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Import renewals"
        description="One row per service, from an Excel (.xlsx) or CSV file. Nothing is saved until you press Import."
        size="lg"
      >
        <div className="grid gap-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <input
              ref={picker}
              type="file"
              accept=".csv,.xlsx"
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                choose(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <Button variant="secondary" loading={busy === "check"} onClick={() => picker.current?.click()}>
              <FileSpreadsheet /> {file ? "Choose another file" : "Choose a file"}
            </Button>
            <Button asChild variant="ghost">
              <a href="/api/renewals/import-template" download>
                <Download /> Download the template
              </a>
            </Button>
            {file && <span className="min-w-0 truncate text-[13px] text-soft">{file.name}</span>}
          </div>

          {result && (
            <>
              <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-px overflow-hidden rounded-control border border-line bg-line">
                <div className="bg-panel p-3">
                  <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-soft">
                    <CheckCircle2 className="size-4 text-success" aria-hidden /> Ready to import
                  </p>
                  <p className="tabular mt-0.5 text-[22px] font-bold">{result.summary.valid}</p>
                </div>
                <div className="bg-panel p-3">
                  <p className="flex items-center gap-1.5 text-[12.5px] font-semibold text-soft">
                    <AlertCircle
                      className={cn("size-4", problems.length ? "text-danger" : "text-faint")}
                      aria-hidden
                    />
                    Will be skipped
                  </p>
                  <p
                    className={cn(
                      "tabular mt-0.5 text-[22px] font-bold",
                      problems.length > 0 && "text-danger",
                    )}
                  >
                    {result.summary.invalid}
                  </p>
                </div>
              </div>

              {result.summary.newCompanies.length > 0 && (
                <Checkbox
                  checked={createCompanies}
                  onChange={(e) => {
                    setCreateCompanies(e.target.checked);
                    if (file) send(file, e.target.checked, false);
                  }}
                  label={`Create ${result.summary.newCompanies.length} ${result.summary.newCompanies.length === 1 ? "company that is" : "companies that are"} not saved yet: ${result.summary.newCompanies.slice(0, 4).join(", ")}${result.summary.newCompanies.length > 4 ? "…" : ""}`}
                />
              )}

              {problems.length > 0 && (
                <div className="min-w-0">
                  <p className="mb-1.5 text-[13px] font-semibold">Rows that will be skipped</p>
                  <ul className="max-h-56 divide-y divide-line overflow-y-auto overscroll-contain rounded-control border border-line">
                    {problems.map((r) => (
                      <li key={r.line} className="flex min-w-0 items-start gap-3 px-3 py-2">
                        <span className="tabular w-14 shrink-0 text-[12.5px] font-semibold text-faint">
                          Row {r.line}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13.5px] font-semibold">
                            {r.service || "(no service)"}
                            {r.client && <span className="font-normal text-soft"> · {r.client}</span>}
                          </span>
                          <span className="block text-[12.5px] text-danger">{r.error}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!file || !result?.summary.valid}
            loading={busy === "import"}
            onClick={() => file && send(file, createCompanies, true)}
          >
            Import {result?.summary.valid ? result.summary.valid : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- a message to the client ----------

/** The period this renewal pays for, e.g. "8 Dec 2026 to 7 Dec 2027". */
export function renewalPeriod(r: Pick<Renewal, "nextDue" | "cycleMonths">) {
  const end = addDays(addMonths(r.nextDue, r.cycleMonths), -1);
  const short = (d: string) => formatDay(d, { weekday: undefined });
  return `${short(r.nextDue)} to ${short(end)}`;
}

function draftMessage(r: Renewal, senderName: string) {
  // "your domain acmetraders.in", "your AMC Clinic website AMC"
  const label =
    r.type === "amc" || r.type === "ssl" ? renewalTypeLabel(r.type) : renewalTypeLabel(r.type).toLowerCase();
  const what = r.type === "other" ? r.name : `${label} ${r.name}`;
  const amount = formatMoney(r.cycle?.amount ?? r.clientPrice);
  return [
    `Hello${r.companyName ? ` ${r.companyName} team` : ""},`,
    "",
    `This is a reminder that your ${what} is due for renewal on ${formatDay(r.nextDue, { weekday: undefined })}.`,
    `Renewal amount: ${amount} (${renewalCycleLabel(r.cycleMonths).toLowerCase()}), covering ${renewalPeriod(r)}.`,
    "",
    "Please confirm and arrange the payment before the due date so the service continues without interruption.",
    "",
    "Thank you,",
    senderName,
  ].join("\n");
}

const digits = (phone: string | null) => {
  const d = (phone ?? "").replace(/\D/g, "");
  // Indian mobile numbers are stored without the country code.
  return d.length === 10 ? `91${d}` : d;
};

/**
 * A ready reminder for the client. It can be edited, then copied or opened in WhatsApp or an email
 * draft; nothing is sent by the app itself. Each way of sending is recorded as a client contact.
 */
export function MessageDialog({ renewal: r, onClose }: { renewal: Renewal; onClose: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const [text, setText] = useState(() => draftMessage(r, me.name));
  const phone = digits(r.companyPhone);
  const subject = `Renewal reminder: ${r.name}`;

  const log = (how: string) =>
    call(
      api.renewals[":id"].events.$post({
        param: { id: String(r.id) },
        json: { kind: "contact", body: `Renewal reminder ${how}` },
      }),
    )
      .then(() => qc.invalidateQueries({ queryKey: [...RENEWALS_KEY] }))
      .catch(() => {});

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title="Message the client"
        description="Edit the text if you like, then copy it or open it in WhatsApp or email. You send it yourself; the app records that you did."
        size="lg"
      >
        <div className="grid gap-3">
          <Field label="Message">
            {(p) => <Textarea {...p} rows={11} value={text} onChange={(e) => setText(e.target.value)} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(text);
                  toast.success("Message copied.");
                  log("copied to send");
                } catch {
                  toast.error("Copying is blocked in this browser. Select the text and copy it.");
                }
              }}
            >
              <Copy /> Copy
            </Button>
            <Button asChild variant="secondary">
              <a
                href={`https://wa.me/${phone}?text=${encodeURIComponent(text)}`}
                target="_blank"
                rel="noreferrer"
                onClick={() => log("opened in WhatsApp")}
              >
                <MessageCircle /> WhatsApp
              </a>
            </Button>
            <Button asChild variant="secondary">
              <a
                href={`mailto:${encodeURIComponent(r.companyEmail ?? "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`}
                onClick={() => log("opened in email")}
              >
                <Mail /> Email
              </a>
            </Button>
          </div>
          <p className="text-[12.5px] text-soft">
            {phone
              ? `WhatsApp opens a chat with ${r.companyPhone}.`
              : "No phone is saved for this company, so WhatsApp will ask who to send to."}{" "}
            {r.companyEmail
              ? `Email is addressed to ${r.companyEmail}.`
              : "No email is saved for this company."}
          </p>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- dashboard ----------

const fetchAttention = () => call(api.renewals.attention.$get());
const attentionQuery = queryOptions({
  queryKey: ["renewals", "attention"],
  queryFn: fetchAttention,
  staleTime: 60_000,
});

/** Overdue and soon-due renewals on the dashboard. Hidden without the module or when all is quiet. */
export function RenewalsAttention() {
  const me = useMe();
  const allowed = me.modules.includes("renewals");
  const { data } = useQuery({ ...attentionQuery, enabled: allowed });
  const overdue = useMemo(() => (data ? data.items.filter((r) => r.nextDue < data.today).length : 0), [data]);
  if (!allowed || !data?.items.length) return null;
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Renewals needing attention"
        description={
          me.role === "manager"
            ? "Overdue or due in the next two weeks"
            : "Yours: overdue or due in the next two weeks"
        }
        actions={
          <>
            {overdue > 0 && <Badge tone="danger">{overdue} overdue</Badge>}
            <Button asChild variant="secondary" size="sm">
              <Link to="/renewals" search={{}}>
                All renewals
              </Link>
            </Button>
          </>
        }
      />
      <ul className="divide-y divide-line">
        {data.items.map((r) => (
          <li key={r.id}>
            <RenewalRow renewal={r} today={data.today} />
          </li>
        ))}
      </ul>
      {data.total > data.items.length && (
        <p className="border-t border-line px-4 py-2 text-[12.5px] text-soft">
          And {data.total - data.items.length} more.
        </p>
      )}
    </Panel>
  );
}
