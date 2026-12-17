import { useSyncExternalStore } from "react";

const KEY = "leaddesk-theme"; // same key as the Flask app, so the preference carries over
/** The company's choice, for people who have not made one. Both are read by the script in index.html. */
const COMPANY_KEY = "company-theme-mode";
export type Theme = "light" | "dark";

const listeners = new Set<() => void>();

function read(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/** Whether light or dark was picked on this device. */
export function pickedTheme() {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

/** Draw in the company's light or dark, unless one was picked here. */
export function followCompany(mode: Theme | null) {
  try {
    if (mode) localStorage.setItem(COMPANY_KEY, mode);
    else localStorage.removeItem(COMPANY_KEY);
  } catch {
    // private mode
  }
  if (pickedTheme()) return;
  const next = mode ?? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  if (next === read()) return;
  document.documentElement.dataset.theme = next;
  for (const l of listeners) l();
}

export function forgetTheme(mode: Theme | null) {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // private mode
  }
  followCompany(mode);
}

export function setTheme(theme: Theme) {
  const apply = () => {
    document.documentElement.dataset.theme = theme;
    for (const l of listeners) l();
  };
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // private mode
  }
  // Cross-fade the whole page when the browser supports view transitions.
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (doc.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    doc.startViewTransition(apply);
  } else apply();
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const theme = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => "light" as Theme,
  );
  return [theme, setTheme];
}
