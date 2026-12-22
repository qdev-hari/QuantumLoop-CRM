import "./lib/zod-jitless";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { isAdminSite } from "./features/platform/api";
import { setUnauthorizedHandler } from "./lib/api";
import { queryClient } from "./lib/query";
import { routeTree } from "./routeTree.gen";
import "./styles/globals.css";
import "./styles/motion.css";
import "./styles/switch.css";

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent", // hover-intent prefetch of detail data (PLAN 8.4)
  defaultPreloadStaleTime: 0,
  defaultViewTransition: true,
  scrollRestoration: true,
  defaultPendingMs: 400,
  defaultPendingMinMs: 300,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// Page transitions must never be able to hold up a navigation. The router renders each new page
// inside the transition's update callback, and a browser only runs that callback once it can draw a
// frame. A tab that is hidden, or "visible" but not drawing (a window behind others, a preview
// pane, prerendering), would otherwise leave the app waiting forever — a blank screen on first
// load. So: skip transitions when hidden or with reduced motion, and if the browser has not run the
// update within 300 ms, run it ourselves and skip the animation. The update runs exactly once.
type ViewTransitionLike = {
  ready: Promise<void>;
  finished: Promise<void>;
  updateCallbackDone: Promise<void>;
  skipTransition(): void;
  types?: Set<string>;
};
type StartVT = (arg?: (() => unknown) | { update?: () => unknown; types?: string[] }) => ViewTransitionLike;
const doc = document as Document & { startViewTransition?: StartVT };
const nativeStart = doc.startViewTransition?.bind(document);
if (nativeStart) {
  doc.startViewTransition = (arg) => {
    const original = typeof arg === "function" ? arg : arg?.update;
    let result: Promise<void> | undefined;
    const runOnce = () => {
      result ??= Promise.resolve(original?.()).then(() => undefined);
      return result;
    };
    const skip =
      document.visibilityState !== "visible" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (skip) {
      const done = runOnce();
      return { ready: done, finished: done, updateCallbackDone: done, skipTransition() {}, types: new Set() };
    }
    const transition = nativeStart(typeof arg === "function" || !arg ? runOnce : { ...arg, update: runOnce });
    window.setTimeout(() => {
      if (result) return; // the browser ran it: animate normally
      transition.skipTransition();
      runOnce();
    }, 300);
    return transition;
  };
}

// A page transition is skipped (and its promise rejects) when the tab is hidden or the layout
// changes mid-transition. The navigation itself still happens, so this is not an error.
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason as { name?: string; message?: string } | undefined;
  if (r?.name === "InvalidStateError" && /transition/i.test(r.message ?? "")) e.preventDefault();
  if (r?.name === "AbortError" && /transition/i.test(r.message ?? "")) e.preventDefault();
});

setUnauthorizedHandler(() => {
  queryClient.setQueryData(["me"], (old: { user: unknown } | undefined) =>
    old ? { ...old, user: null } : old,
  );
  const path = window.location.pathname;
  if (!["/login", "/setup", "/admin-login", "/choose-password"].includes(path)) {
    router.navigate({ to: "/login", search: { next: path + window.location.search } });
  }
});

const root = createRoot(document.getElementById("root")!);
const show = (app: React.ReactNode) =>
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>{app}</QueryClientProvider>
    </StrictMode>,
  );
// The super admin site is a separate app on its own address, downloaded only there.
isAdminSite().then((admin) => {
  if (admin) import("./features/platform/platform-app").then(({ PlatformApp }) => show(<PlatformApp />));
  else show(<RouterProvider router={router} />);
});
