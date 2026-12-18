// Arrival check-in (SPEC 8.3), with the best position lib/location.ts can get. If location is denied, unavailable or
// unsupported, the executive may continue without GPS after confirming.
import { Link } from "@tanstack/react-router";
import { Crosshair, LocateFixed, MapPinOff, RefreshCw } from "lucide-react";
import { Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Panel, PanelHeader } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { useLocationFix } from "@/lib/location";
import { useOptimistic } from "@/lib/query";
import type { VisitDetail } from "./api";
import { locationQuality, MapPreview } from "./status";

export function CheckInPanel({ detail }: { detail: VisitDetail }) {
  const { visit, activeSession } = detail;
  const { locating, fix, readings, failure, timedOut, locate, stop: stopWatch } = useLocationFix();

  const checkIn = useOptimistic({
    mutationFn: (body: {
      locationStatus: string;
      latitude?: string;
      longitude?: string;
      accuracy?: string;
    }) => call(api.field.visits[":id"]["check-in"].$post({ param: { id: String(visit.id) }, json: body })),
    apply: () => [
      [
        ["field", "visit", visit.id],
        (old: VisitDetail) => ({
          ...old,
          visit: { ...old.visit, status: "checked_in", checkinAt: new Date().toISOString() },
          can: { ...old.can, checkin: false, complete: true },
        }),
      ],
    ],
    invalidate: [["field"]],
    success: (r) => r.message,
    onSuccess: () => stopWatch(),
  });

  const confirmHere = () => {
    if (!fix) return;
    stopWatch();
    checkIn.mutate({
      locationStatus: "captured",
      latitude: fix.lat.toFixed(7),
      longitude: fix.lng.toFixed(7),
      accuracy: fix.accuracy.toFixed(1),
    });
  };

  const withoutGps = async () => {
    if (!failure) return;
    const ok = await confirmAction({
      title: "Continue without a GPS point?",
      description: "The manager will see that location was unavailable for this check-in.",
      confirmLabel: "Check in without GPS",
      danger: true,
    });
    if (ok) checkIn.mutate({ locationStatus: failure.status });
  };

  const quality = fix ? locationQuality(fix.accuracy) : null;
  const noSession = !activeSession;

  return (
    <Panel className="border-transparent">
      <PanelHeader
        title="Arrival check-in"
        description="Get a GPS fix, confirm the point on the map, then check in."
      />
      <div className="grid gap-3 p-4">
        {noSession ? (
          <div className="rounded-control bg-warning-soft px-3 py-2.5 text-[13.5px]">
            <p className="font-semibold text-warning">Start your day before checking in.</p>
            <Link
              to="/field-visits"
              className="mt-1 inline-flex min-h-10 items-center font-semibold text-link underline-offset-4 hover:underline"
            >
              Go to Field Sales to start my day
            </Link>
          </div>
        ) : (
          <>
            <div aria-live="polite" className="min-h-6 text-[13.5px]">
              {locating && !fix && <p className="text-soft">Waiting for a high-accuracy GPS reading…</p>}
              {fix && quality && (
                <p className="flex flex-wrap items-center gap-2">
                  <Badge tone={quality.tone}>{quality.label} accuracy</Badge>
                  <span className="tabular font-semibold">±{Math.round(fix.accuracy)} m</span>
                  <span className="text-faint">
                    · {readings} GPS reading{readings === 1 ? "" : "s"}
                    {locating ? " · improving…" : timedOut ? " · best reading saved" : ""}
                  </span>
                </p>
              )}
              {!locating && !fix && !failure && <p className="text-soft">GPS has not been acquired yet.</p>}
            </div>
            <Reveal show={!!failure}>
              <p
                role="alert"
                className="flex items-start gap-2 rounded-control bg-danger-soft px-3 py-2 text-[13px] font-semibold text-danger"
              >
                <MapPinOff className="mt-0.5 size-4 shrink-0" aria-hidden /> {failure?.message}
              </p>
            </Reveal>
            {fix && <MapPreview lat={fix.lat} lng={fix.lng} title="Live GPS check-in preview" />}
            <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
              {fix ? (
                <Button size="lg" onClick={confirmHere} loading={checkIn.isPending}>
                  <LocateFixed /> Confirm check-in here
                </Button>
              ) : null}
              <Button
                size="lg"
                variant={fix ? "secondary" : "primary"}
                onClick={locate}
                loading={locating && !fix}
                disabled={checkIn.isPending}
              >
                {fix || failure ? <RefreshCw /> : <Crosshair />}
                {locating
                  ? "Improving GPS…"
                  : failure
                    ? "Try GPS again"
                    : fix
                      ? "Refresh GPS"
                      : "Get precise location"}
              </Button>
              {failure && (
                <Button size="lg" variant="danger" onClick={withoutGps} disabled={checkIn.isPending}>
                  Continue without GPS
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
