// Arrival check-in (SPEC 8.3). Watches the position with high accuracy for up to 20 s, keeping the
// most accurate fix and stopping early at 20 m or better. If location is denied, unavailable or
// unsupported, the executive may continue without GPS after confirming.
import { Link } from "@tanstack/react-router";
import { Crosshair, LocateFixed, MapPinOff, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Reveal } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { Badge, Panel, PanelHeader } from "@/components/ui/display";
import { api, call } from "@/lib/api";
import { useOptimistic } from "@/lib/query";
import type { VisitDetail } from "./api";
import { locationQuality, MapPreview } from "./status";

const WATCH_MS = 20_000;
const GOOD_ENOUGH_M = 20;

type Fix = { lat: number; lng: number; accuracy: number };
type Failure = { status: "denied" | "unavailable" | "unsupported"; message: string };

export function CheckInPanel({ detail }: { detail: VisitDetail }) {
  const { visit, activeSession } = detail;
  const [locating, setLocating] = useState(false);
  const [fix, setFix] = useState<Fix | null>(null);
  const [readings, setReadings] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const watchRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const bestRef = useRef(Number.POSITIVE_INFINITY);

  const stopWatch = () => {
    if (watchRef.current !== null) navigator.geolocation?.clearWatch(watchRef.current);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    watchRef.current = null;
    timerRef.current = null;
    setLocating(false);
  };

  useEffect(() => () => stopWatch(), []);

  const fail = (f: Failure) => {
    stopWatch();
    setFailure(f);
  };

  const locate = () => {
    stopWatch();
    bestRef.current = Number.POSITIVE_INFINITY;
    setFix(null);
    setReadings(0);
    setFailure(null);
    setTimedOut(false);
    if (!("geolocation" in navigator)) {
      fail({ status: "unsupported", message: "This browser does not provide device location." });
      return;
    }
    setLocating(true);
    watchRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        setReadings((n) => n + 1);
        const { latitude, longitude, accuracy } = pos.coords;
        if (!Number.isFinite(accuracy) || accuracy >= bestRef.current) return;
        bestRef.current = accuracy;
        setFix({ lat: latitude, lng: longitude, accuracy });
        if (accuracy <= GOOD_ENOUGH_M) stopWatch();
      },
      (err) => {
        const denied = err.code === err.PERMISSION_DENIED;
        fail(
          denied
            ? {
                status: "denied",
                message: "Location permission was denied. Enable it in browser settings and try again.",
              }
            : {
                status: "unavailable",
                message: "GPS could not get a position. Move near a window or outdoors and try again.",
              },
        );
      },
      { enableHighAccuracy: true, timeout: WATCH_MS, maximumAge: 0 },
    );
    timerRef.current = window.setTimeout(() => {
      stopWatch();
      if (bestRef.current === Number.POSITIVE_INFINITY)
        fail({
          status: "unavailable",
          message: "No GPS reading was received. Move near a window or outdoors and try again.",
        });
      else setTimedOut(true);
    }, WATCH_MS);
  };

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
    <Panel className="border-accent/30">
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
