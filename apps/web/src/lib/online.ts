// Whether the server can be reached. The browser only knows that it has a network at all, which on a weak
// signal is often true while nothing gets through, so requests report how they went as well.
import { useSyncExternalStore } from "react";

const PROBE_MS = 5000;
const listeners = new Set<() => void>();
let failing = false;
let timer: number | undefined;
let was = false;

export const isOffline = () => !navigator.onLine || failing;

function update() {
  if (isOffline() === was) return;
  was = !was;
  for (const fn of listeners) fn();
}

async function probe() {
  try {
    await fetch("/api/health", { cache: "no-store" });
    reached();
  } catch {
    timer = window.setTimeout(probe, PROBE_MS);
  }
}

/** A request got an answer, whatever it was. */
export function reached() {
  failing = false;
  window.clearTimeout(timer);
  update();
}

/** A request got no answer. Asks again until one comes. */
export function unreachable() {
  if (!failing) {
    failing = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(probe, PROBE_MS);
  }
  update();
}

window.addEventListener("offline", update);
window.addEventListener("online", () => {
  window.clearTimeout(timer);
  if (failing) void probe();
  update();
});

function subscribe(fn: () => void) {
  listeners.add(fn);
  update();
  return () => void listeners.delete(fn);
}

export const useOffline = () => useSyncExternalStore(subscribe, isOffline);
