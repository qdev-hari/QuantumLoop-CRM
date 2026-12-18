// Punching with a selfie and a location, for companies that ask for them, and looking at them afterwards.
import type { AttendanceMode } from "@crm/shared/attendance";
import { useQuery } from "@tanstack/react-query";
import { Check, LocateFixed, MapPin, MapPinOff, RefreshCw } from "lucide-react";
import { useState } from "react";
import { type Ask, AskDialog } from "@/components/ui/ask";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Avatar, Badge, Panel, PanelHeader } from "@/components/ui/display";
import { Field, Input } from "@/components/ui/field";
import { CameraCapture } from "@/features/field/camera-capture";
import { api, call, upload } from "@/lib/api";
import { useLocationFix } from "@/lib/location";
import { useOptimistic } from "@/lib/query";
import { formatDay } from "@/lib/utils";
import { approvalsQuery, clock, punchesQuery, settingsQuery } from "./queries";

/** What this company asks for at each punch. */
export function useEvidence() {
  const { data } = useQuery(settingsQuery);
  return {
    in: { selfie: !!data?.selfieIn, location: !!data?.location },
    out: { selfie: !!data?.selfieOut, location: !!data?.location },
    ready: !!data,
  };
}

export function PunchDialog({
  kind,
  mode,
  need,
  onClose,
  onDone,
}: {
  kind: "in" | "out";
  mode: AttendanceMode;
  need: { selfie: boolean; location: boolean };
  onClose: () => void;
  onDone: () => void;
}) {
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [note, setNote] = useState("");
  const gps = useLocationFix();
  const missing = [need.selfie && !photo && "selfie", need.location && !gps.fix && "location"].filter(
    Boolean,
  );
  const verb = kind === "in" ? "Punch in" : "Punch out";
  const save = useOptimistic({
    mutationFn: () => {
      const form = new FormData();
      form.set("kind", kind);
      form.set("mode", mode);
      if (photo) form.set("photo", photo, "selfie.jpg");
      if (gps.fix) for (const [k, v] of Object.entries(gps.fix)) form.set(k, String(v));
      form.set("note", note);
      return upload("/attendance/punch", form);
    },
    invalidate: [["attendance"]],
    success: kind === "in" ? "Punched in." : "Punched out.",
    onSuccess: () => {
      onClose();
      onDone();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={verb} description="Seen only by you and your managers." size="sm">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(undefined);
          }}
        >
          {need.selfie && <CameraCapture front label="Selfie" value={photo} onChange={setPhoto} />}
          {need.location && (
            <div className="grid gap-2 rounded-panel border border-line bg-panel-tint p-3 sm:p-4">
              <h3 className="text-[14px] font-bold">Location</h3>
              <Button
                size="lg"
                variant={gps.fix ? "secondary" : "primary"}
                loading={gps.locating && !gps.fix}
                onClick={gps.locate}
              >
                {gps.fix || gps.failure ? <RefreshCw /> : <LocateFixed />}
                {gps.fix || gps.failure ? "Fetch again" : "Fetch location"}
              </Button>
              {gps.fix && (
                <p className="flex items-center gap-2 text-[13.5px] text-success">
                  <Check className="size-4" aria-hidden /> Fetched, to within {Math.round(gps.fix.accuracy)} m
                </p>
              )}
              {gps.failure && (
                <p className="flex items-start gap-2 text-[13.5px] text-danger">
                  <MapPinOff className="mt-0.5 size-4 shrink-0" aria-hidden /> {gps.failure.message}
                </p>
              )}
            </div>
          )}
          {missing.length > 0 && (
            <Field
              label={`Can't give the ${missing.join(" or ")}? Say why`}
              hint="Your manager looks at punches without them."
            >
              {(p) => <Input {...p} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          )}
          <DialogFooter>
            <Button variant="secondary" size="lg" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              size="lg"
              loading={save.isPending}
              disabled={missing.length > 0 && !note.trim()}
            >
              {verb}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Punch = {
  id: number;
  kind: string;
  at: string;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  note: string | null;
  hasPhoto: boolean;
  needsReview: boolean;
};

function PunchEvidence({ p }: { p: Punch }) {
  const photo = `/api/attendance/punches/${p.id}/photo`;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      {p.hasPhoto ? (
        <a href={photo} target="_blank" rel="noopener noreferrer" className="shrink-0">
          <img
            src={photo}
            alt={`Selfie at punch ${p.kind}`}
            loading="lazy"
            className="size-14 rounded-control object-cover"
          />
        </a>
      ) : null}
      <div className="min-w-0 text-[13px]">
        <p className="font-semibold">
          Punch {p.kind}, {clock(p.at)} {p.needsReview && <Badge tone="warning">To look at</Badge>}
        </p>
        {p.lat !== null && p.lng !== null ? (
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-link hover:underline"
          >
            <MapPin className="size-3.5" aria-hidden /> Location, to within {Math.round(p.accuracy ?? 0)} m
          </a>
        ) : (
          <p className="text-faint">No location</p>
        )}
        {p.note && <p className="break-words text-soft">“{p.note}”</p>}
      </div>
    </div>
  );
}

/** Punches made without a selfie or a location that was asked for. */
export function PunchReviews() {
  const { data } = useQuery(approvalsQuery);
  const [ask, setAsk] = useState<Ask | null>(null);
  const punches = data?.punches ?? [];
  if (!punches.length) return null;
  return (
    <Panel>
      <PanelHeader
        title={`Punches to look at · ${punches.length}`}
        description="A selfie or location was missing. They count as normal; marking one only clears it from here."
      />
      <ul className="divide-y divide-line">
        {punches.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <Avatar name={p.name} id={p.userId} size="sm" />
            <div className="min-w-0 basis-36">
              <p className="truncate text-[14px] font-semibold">{p.name}</p>
              <p className="text-[12.5px] text-soft">{formatDay(p.day)}</p>
            </div>
            <PunchEvidence p={p} />
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                setAsk({
                  title: `${p.name}, ${formatDay(p.day)}`,
                  submit: "Mark as looked at",
                  invalidate: ["attendance"],
                  fields: [{ key: "note", label: "Note (optional)" }],
                  send: (v) =>
                    call(
                      api.attendance.punches[":id"].review.$post({
                        param: { id: String(p.id) },
                        json: { note: v.note },
                      }),
                    ),
                })
              }
            >
              Looked at
            </Button>
          </li>
        ))}
      </ul>
      <AskDialog ask={ask} onClose={() => setAsk(null)} />
    </Panel>
  );
}

/** The selfies and locations of one person's day. */
export function DayEvidence({ userId, day }: { userId: number; day: string }) {
  const { data } = useQuery(punchesQuery(userId, day));
  if (!data?.punches.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-4 border-t border-line pt-3">
      {data.punches.map((p) => (
        <PunchEvidence key={p.id} p={p} />
      ))}
    </div>
  );
}
