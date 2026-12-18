// Adding a visit from the Visits tab: pick a case, and go straight to it. Field staff add their own;
// people who manage cases may also send someone else.
import { todayIst } from "@crm/shared/time";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FormGrid, Input, Select } from "@/components/ui/field";
import { useDebounced } from "@/features/leads/lib";
import { ApiError, api, call, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/auth";
import { queryClient } from "@/lib/query";
import { useNames } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { caseOptionsQuery, casesQuery } from "./queries";

type Pick = { id: number; borrowerName: string; number: string; area?: string | null; lenderName?: string };

export function AddVisit({ open, onClose, of }: { open: boolean; onClose: () => void; of?: Pick }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      {open && <AddVisitForm onClose={onClose} of={of} />}
    </Dialog>
  );
}

function AddVisitForm({ onClose, of }: { onClose: () => void; of?: Pick }) {
  const me = useMe();
  const names = useNames("case");
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim(), 250);
  const { data } = useQuery({ ...casesQuery(term ? { q: term } : {}), enabled: !of });
  const { data: options } = useQuery(caseOptionsQuery);
  const [chosen, setChosen] = useState<Pick | null>(of ?? null);
  const [day, setDay] = useState(todayIst());
  const [who, setWho] = useState(String(me.id));
  const [address, setAddress] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const people = (options?.people ?? []).filter((p) => p.id !== me.id);

  const open = (id: number) => {
    onClose();
    navigate({ to: "/cases/visits/$id", params: { id: String(id) } });
  };
  const save = async () => {
    if (!chosen) return setErrors({ case: `Choose a ${names.one}.` });
    setBusy(true);
    setErrors({});
    try {
      const r = await call(
        api.cases[":id"].visits.$post({
          param: { id: String(chosen.id) },
          json: { assigneeId: Number(who), day, address },
        }),
      );
      toast.success(r.message);
      queryClient.invalidateQueries({ queryKey: ["cases"] });
      if (who === String(me.id)) open(r.id);
      else onClose();
    } catch (err) {
      // Already there: take them to it.
      if (err instanceof ApiError && typeof err.extra.visitId === "number") {
        toast.info(err.message);
        return open(err.extra.visitId);
      }
      const fields = err instanceof ApiError ? err.fields : undefined;
      setErrors(fields && Object.keys(fields).length ? fields : { form: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent
      title="Add a visit"
      description="You fetch the location and take photos on the next screen, at the address."
    >
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {!of && (
          <Field label={`Which ${names.one}`} required error={errors.case}>
            {(p) => (
              <div className="grid gap-2">
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
                    aria-hidden
                  />
                  <Input
                    {...p}
                    type="search"
                    className="pl-9"
                    placeholder="Borrower, phone or number"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                  />
                </div>
                <ul className="grid max-h-60 gap-1 overflow-y-auto">
                  {data?.items.slice(0, 20).map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        aria-pressed={chosen?.id === c.id}
                        onClick={() => setChosen(c)}
                        className={cn(
                          "w-full rounded-control px-3 py-2 text-left transition-colors",
                          chosen?.id === c.id
                            ? "bg-primary text-primary-ink"
                            : "bg-field hover:bg-field-hover",
                        )}
                      >
                        <span className="block truncate text-[14px] font-semibold">{c.borrowerName}</span>
                        <span className="block truncate text-[12.5px] opacity-80">
                          {[c.number, c.area, c.lenderName].filter(Boolean).join(" · ")}
                        </span>
                      </button>
                    </li>
                  ))}
                  {data && !data.items.length && (
                    <li className="py-3 text-center text-[13.5px] text-soft">
                      {term ? `No open ${names.many} match.` : `You have no open ${names.many}.`}
                    </li>
                  )}
                </ul>
              </div>
            )}
          </Field>
        )}
        <FormGrid className="items-start">
          {people.length > 0 && (
            <Field label="Who goes" error={errors.assigneeId}>
              {(p) => (
                <Select
                  {...p}
                  value={who}
                  onChange={(e) => setWho(e.target.value)}
                  options={[
                    { value: String(me.id), label: "Me" },
                    ...people.map((x) => ({ value: String(x.id), label: x.name })),
                  ]}
                />
              )}
            </Field>
          )}
          <Field label="Day" error={errors.day}>
            {(p) => (
              <Input
                {...p}
                type="date"
                min={todayIst()}
                value={day}
                onChange={(e) => setDay(e.target.value)}
              />
            )}
          </Field>
          <Field label="Another address (optional)" hint="Empty: the saved address." error={errors.address}>
            {(p) => (
              <Input {...p} value={address} maxLength={500} onChange={(e) => setAddress(e.target.value)} />
            )}
          </Field>
        </FormGrid>
        {errors.form && (
          <p
            role="alert"
            className="rounded-control bg-danger-soft px-3 py-2 text-[13px] font-semibold text-danger"
          >
            {errors.form}
          </p>
        )}
        <DialogFooter>
          <Button variant="secondary" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="lg" loading={busy}>
            Add visit
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
