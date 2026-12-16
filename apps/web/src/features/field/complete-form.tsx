// Visit report and camera evidence (SPEC 8.4). Sent as multipart with binary JPEG parts.
import { NO_CARD_REASONS, VISIT_OUTCOMES } from "@crm/shared/enums";
import { useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { motion, Reveal, useReducedMotion } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Field, FormGrid, Input, Select, Textarea } from "@/components/ui/field";
import { ApiError, errorMessage, upload } from "@/lib/api";
import type { Visit, VisitDetail } from "./api";
import { CameraCapture } from "./camera-capture";

function mb(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function CompleteForm({ detail }: { detail: VisitDetail }) {
  const { visit, photos } = detail;
  const qc = useQueryClient();
  const reduce = useReducedMotion();
  const savedOffice = photos.some((p) => p.photoType === "office");
  const savedCard = photos.some((p) => p.photoType === "visiting_card");
  const [form, setForm] = useState(() => initial(visit));
  const [office, setOffice] = useState<Blob | null>(null);
  const [card, setCard] = useState<Blob | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const hasCard = !!card || savedCard;
  const correcting = visit.status === "needs_correction";

  const submit = async () => {
    setError("");
    setFields({});
    // Mirror the server's checks so the executive gets the message before uploading.
    if (!form.contact_name || !form.people_met || !form.discussion || !form.outcome)
      return setError("Contact name, people met, discussion, and visit outcome are required.");
    if (!office && !savedOffice)
      return setError("Capture an office photo with the camera before completing the visit.");
    if (!hasCard && (!form.no_card_reason || !form.no_card_explanation))
      return setError("Capture the visiting card, or choose a reason and enter an explanation.");

    const body = new FormData();
    for (const [k, v] of Object.entries(form)) body.append(k, v);
    if (office) body.append("office_photo", office, "office.jpg");
    if (card) body.append("card_photo", card, "card.jpg");
    setSending(true);
    try {
      const r = await upload<{ message: string }>(`/field/visits/${visit.id}/complete`, body);
      toast.success(r.message);
      qc.setQueryData(["field", "visit", visit.id], (old: VisitDetail | undefined) =>
        old
          ? {
              ...old,
              visit: { ...old.visit, status: "review_pending", reviewStatus: "pending" },
              can: { ...old.can, complete: false },
            }
          : old,
      );
      await qc.invalidateQueries({ queryKey: ["field"] });
      window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError && err.fields) setFields(err.fields);
    } finally {
      setSending(false);
    }
  };

  const uploadBytes = (office?.size ?? 0) + (card?.size ?? 0);
  const photoCount = (office ? 1 : 0) + (card ? 1 : 0);

  return (
    <Panel className="border-transparent">
      <PanelHeader
        title={correcting ? "Correct and resubmit" : "Complete visit"}
        description="These details update the linked lead and contact. Photos are evidence for the manager."
      />
      <form
        className="grid gap-6 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={sending} className="grid gap-6">
          <section className="grid gap-4">
            <h3 className="text-[13px] font-bold uppercase tracking-wide text-faint">Contact details</h3>
            <FormGrid cols={2}>
              <Field label="Contact name" required>
                {(p) => (
                  <Input
                    {...p}
                    required
                    autoComplete="off"
                    placeholder="Full name"
                    value={form.contact_name}
                    onChange={set("contact_name")}
                  />
                )}
              </Field>
              <Field label="Designation">
                {(p) => (
                  <Input
                    {...p}
                    placeholder="e.g. Operations Manager"
                    value={form.contact_designation}
                    onChange={set("contact_designation")}
                  />
                )}
              </Field>
              <Field label="Phone">
                {(p) => (
                  <Input
                    {...p}
                    type="tel"
                    inputMode="tel"
                    placeholder="Phone number"
                    value={form.contact_phone}
                    onChange={set("contact_phone")}
                  />
                )}
              </Field>
              <Field label="Email">
                {(p) => (
                  <Input
                    {...p}
                    type="email"
                    inputMode="email"
                    placeholder="name@company.com"
                    value={form.contact_email}
                    onChange={set("contact_email")}
                  />
                )}
              </Field>
            </FormGrid>
          </section>

          <section className="grid gap-4">
            <h3 className="text-[13px] font-bold uppercase tracking-wide text-faint">Visit report</h3>
            <Field label="People met" required>
              {(p) => (
                <Input
                  {...p}
                  required
                  placeholder="Names and designations"
                  value={form.people_met}
                  onChange={set("people_met")}
                />
              )}
            </Field>
            <Field label="Discussion" required>
              {(p) => (
                <Textarea
                  {...p}
                  required
                  placeholder="What did you discuss?"
                  value={form.discussion}
                  onChange={set("discussion")}
                />
              )}
            </Field>
            <FormGrid cols={2}>
              <Field label="Outcome" required error={fields.outcome}>
                {(p) => (
                  <Select
                    {...p}
                    required
                    placeholder="Choose outcome…"
                    options={VISIT_OUTCOMES}
                    value={form.outcome}
                    onChange={set("outcome")}
                  />
                )}
              </Field>
              <Field label="Follow-up date" hint="Also set on the lead." error={fields.followUpDate}>
                {(p) => (
                  <Input {...p} type="date" value={form.follow_up_date} onChange={set("follow_up_date")} />
                )}
              </Field>
            </FormGrid>
            <Field label="Next action">
              {(p) => (
                <Input
                  {...p}
                  placeholder="Call, send proposal, arrange demo…"
                  value={form.next_action}
                  onChange={set("next_action")}
                />
              )}
            </Field>
            <Field label="Notes">
              {(p) => (
                <Textarea
                  {...p}
                  rows={2}
                  placeholder="Add a note"
                  value={form.notes}
                  onChange={set("notes")}
                />
              )}
            </Field>
          </section>

          <section className="grid gap-4">
            <h3 className="text-[13px] font-bold uppercase tracking-wide text-faint">Photos</h3>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-[repeat(2,minmax(0,1fr))]">
              <CameraCapture
                label="Office photo"
                required={!savedOffice}
                saved={savedOffice}
                hint="Live camera only — there is no gallery or file picker."
                value={office}
                onChange={setOffice}
              />
              <CameraCapture
                label="Visiting card"
                saved={savedCard}
                hint="Capture the card. The contact fields above stay the searchable record."
                value={card}
                onChange={setCard}
              />
            </div>
            <Reveal show={!hasCard}>
              <FormGrid cols={2}>
                <Field label="If no card was obtained" required>
                  {(p) => (
                    <Select
                      {...p}
                      placeholder="Choose reason…"
                      options={NO_CARD_REASONS}
                      value={form.no_card_reason}
                      onChange={set("no_card_reason")}
                    />
                  )}
                </Field>
                <Field label="Explanation" required>
                  {(p) => (
                    <Textarea
                      {...p}
                      rows={2}
                      placeholder="Explain why no card could be captured"
                      value={form.no_card_explanation}
                      onChange={set("no_card_explanation")}
                    />
                  )}
                </Field>
              </FormGrid>
            </Reveal>
          </section>
        </fieldset>

        <Reveal show={!!error}>
          <p
            role="alert"
            className="rounded-control bg-danger-soft px-3 py-2 text-[13.5px] font-semibold text-danger"
          >
            {error}
          </p>
        </Reveal>

        <div className="grid gap-2">
          {sending && (
            <div aria-live="polite" className="grid gap-1.5">
              <div className="h-1.5 overflow-hidden rounded-full bg-panel-tint">
                <motion.div
                  className="h-full w-1/3 rounded-full bg-accent"
                  animate={reduce ? undefined : { x: ["-100%", "300%"] }}
                  transition={{ duration: 1.1, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }}
                />
              </div>
              <p className="text-[12.5px] text-soft">
                {photoCount
                  ? `Uploading ${photoCount} photo${photoCount === 1 ? "" : "s"} (${mb(uploadBytes)})…`
                  : "Submitting the report…"}{" "}
                Keep this page open.
              </p>
            </div>
          )}
          <Button type="submit" size="lg" loading={sending} className="w-full sm:w-auto sm:justify-self-end">
            <Send /> {sending ? "Submitting…" : "Submit for manager review"}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function initial(v: Visit) {
  return {
    contact_name: v.contactPerson || v.leadName || "",
    contact_designation: v.contactDesignation || v.leadDesignation || "",
    contact_phone: v.contactPhone || v.leadPhone || "",
    contact_email: v.contactEmail || v.leadEmail || "",
    people_met: v.peopleMet || "",
    discussion: v.discussion || "",
    outcome: v.outcome || "",
    follow_up_date: v.followUpDate || "",
    next_action: v.nextAction || "",
    notes: v.notes || "",
    no_card_reason: v.noCardReason || "",
    no_card_explanation: v.noCardExplanation || "",
  };
}
