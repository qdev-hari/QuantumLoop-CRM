import { useSyncExternalStore } from "react";
import { type Background, backgroundById, DEFAULT_BACKGROUND } from "./backgrounds";

const KEY = "leaddesk-theme"; // same key as the Flask app, so the preference carries over
type Theme = "light" | "dark";

const listeners = new Set<() => void>();

function read(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  const apply = () => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      // private mode
    }
    for (const l of listeners) l();
  };
  // Cross-fade the whole page when the browser supports view transitions.
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (doc.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    doc.startViewTransition(apply);
  } else apply();
}

/** A value kept in localStorage on this device, shared live between every component using it. */
function deviceSetting<T extends string>(key: string, fallback: T) {
  const listeners = new Set<() => void>();
  const read = (): T => {
    try {
      return (localStorage.getItem(key) as T | null) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const write = (value: T) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // private mode
    }
    for (const l of listeners) l();
  };
  const use = (): [T, (v: T) => void] => {
    const value = useSyncExternalStore(
      (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      read,
      () => fallback,
    );
    return [value, write];
  };
  return use;
}

// Theme menu > "Sidebar background": whether the sidebar shows the chosen background (on unless
// switched off), and which background that is. The sign-in page always shows the chosen one.
const useSidebarSetting = deviceSetting<"on" | "off">("sidebar-gradient", "on");
const useBackgroundSetting = deviceSetting<string>("app-background", DEFAULT_BACKGROUND);

export function useSidebarGradient(): [boolean, (on: boolean) => void] {
  const [value, set] = useSidebarSetting();
  return [value !== "off", (on) => set(on ? "on" : "off")];
}

export function useBackground(): [Background, (id: string) => void] {
  const [id, set] = useBackgroundSetting();
  return [backgroundById(id), set];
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
