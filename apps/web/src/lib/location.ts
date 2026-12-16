// The device's location, read only while someone waits for it after tapping a button. Watches for up to
// 20 s, keeping the most accurate reading and stopping early at 20 m or better.
import { useEffect, useRef, useState } from "react";

const WATCH_MS = 20_000;
const GOOD_ENOUGH_M = 20;

export type Fix = { lat: number; lng: number; accuracy: number };
export type LocationFailure = { status: "denied" | "unavailable" | "unsupported"; message: string };

export function useLocationFix() {
  const [locating, setLocating] = useState(false);
  const [fix, setFix] = useState<Fix | null>(null);
  const [readings, setReadings] = useState(0);
  const [failure, setFailure] = useState<LocationFailure | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const watchRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const bestRef = useRef(Number.POSITIVE_INFINITY);

  const stop = () => {
    if (watchRef.current !== null) navigator.geolocation?.clearWatch(watchRef.current);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    watchRef.current = null;
    timerRef.current = null;
    setLocating(false);
  };

  useEffect(() => () => stop(), []);

  const fail = (f: LocationFailure) => {
    stop();
    setFailure(f);
  };

  const locate = () => {
    stop();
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
        if (accuracy <= GOOD_ENOUGH_M) stop();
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
      stop();
      if (bestRef.current === Number.POSITIVE_INFINITY)
        fail({
          status: "unavailable",
          message: "No GPS reading was received. Move near a window or outdoors and try again.",
        });
      else setTimedOut(true);
    }, WATCH_MS);
  };

  return { locating, fix, readings, failure, timedOut, locate, stop };
}
