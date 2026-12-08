// Desktop notifications and the notification chime for live updates (SPEC 13.4).

const SOUND_KEY = "live-sound";
const CLAIM_KEY = "live-sound-claim";

/** True while the user is looking at this tab. */
export function attending() {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function desktopPermission(): NotificationPermission | "unsupported" {
  return "Notification" in window ? Notification.permission : "unsupported";
}

export async function requestDesktop() {
  if (!("Notification" in window)) return "unsupported" as const;
  return Notification.requestPermission();
}

/** Shows a desktop notification; false when it could not be shown (no permission, unsupported). */
export function showDesktop(title: string, opts: NotificationOptions, onClick: () => void) {
  if (desktopPermission() !== "granted") return false;
  try {
    const n = new Notification(title, { icon: "/icon-192.png", ...opts });
    n.onclick = () => {
      window.focus();
      n.close();
      onClick();
    };
    return true;
  } catch {
    return false; // e.g. Android Chrome, which only allows service-worker notifications
  }
}

export function soundEnabled() {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setSoundEnabled(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  } catch {
    // ignore
  }
}

let ctx: AudioContext | null = null;

/**
 * Browsers only allow sound after the user has interacted with the page, so the audio context is
 * created and resumed on the first click or key press. Returns a cleanup function.
 */
export function unlockSound() {
  const unlock = () => {
    try {
      ctx ??= new AudioContext();
      if (ctx.state === "suspended") void ctx.resume();
    } catch {
      // no Web Audio
    }
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
  return () => {
    window.removeEventListener("pointerdown", unlock);
    window.removeEventListener("keydown", unlock);
  };
}

/** Only one of the user's open tabs should chime for a given event. */
function claim(tag: string) {
  try {
    if (localStorage.getItem(CLAIM_KEY) === tag) return false;
    localStorage.setItem(CLAIM_KEY, tag);
  } catch {
    // no storage: just play
  }
  return true;
}

/** A short two-note chime. `tag` identifies the event so several open tabs do not all play it. */
export function playChime(tag?: string) {
  if (!soundEnabled() || !ctx || ctx.state !== "running") return;
  if (tag && !claim(tag)) return;
  const t0 = ctx.currentTime;
  const notes: [number, number][] = [
    [880, 0],
    [1174.66, 0.13],
  ];
  for (const [freq, at] of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(0.18, t0 + at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.32);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 0.34);
  }
}
