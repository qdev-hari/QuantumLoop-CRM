// Asking Google for permission in a small window, so the person stays where they are.
//
// The window goes to the server's connect route, on to Google's own screen, and ends on
// /google-done, which reports here over a BroadcastChannel and closes itself. A channel is used
// because Google's pages cut the tie between a pop-up and the window that opened it, so neither
// `window.opener` nor `popup.closed` can be relied on.

export const GOOGLE_CHANNEL = "crm-google";
export type GoogleResult = { ok: true } | { ok: false; error: string };

const connectUrl = (params: Record<string, string>) =>
  `/api/calendar/connect?${new URLSearchParams(params).toString()}`;

export type GoogleAsk = {
  /** Settles when Google's screen is finished with. Never settles if the person just leaves the window open. */
  result: Promise<GoogleResult>;
  /** Stop waiting (the person changed their mind). */
  cancel: () => void;
};

/**
 * Opens Google's permission screen for creating Meet meetings. Call it straight from a click:
 * a window opened any later is blocked by the browser. Returns null when the browser blocked it
 * anyway; `allowMeetingsFullPage` is the way round that.
 */
export function allowMeetings(): GoogleAsk | null {
  const width = 520;
  const height = 680;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  const popup = window.open(
    connectUrl({ meet: "1", popup: "1" }),
    "crm-google",
    `popup=yes,width=${width},height=${height},left=${left},top=${top}`,
  );
  if (!popup) return null;
  const channel = new BroadcastChannel(GOOGLE_CHANNEL);
  let settle: (r: GoogleResult) => void = () => {};
  const result = new Promise<GoogleResult>((resolve) => {
    settle = (r) => {
      channel.close();
      resolve(r);
    };
  });
  channel.onmessage = (e: MessageEvent<GoogleResult>) => settle(e.data);
  return {
    result,
    cancel: () => {
      settle({ ok: false, error: "" });
      try {
        popup.close();
      } catch {
        // Google's page may have cut the tie; the person closes it themselves.
      }
    },
  };
}

/** The same visit as a whole page, coming back to where the person is now. */
export function allowMeetingsFullPage() {
  const here = window.location.pathname + window.location.search;
  window.location.href = connectUrl({ meet: "1", next: here });
}
