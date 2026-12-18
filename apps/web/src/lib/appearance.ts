// The person's chosen look (shared/appearance.ts), applied to the page. It is kept with their account, so
// it follows them to other devices, and also on this device, so that index.html can draw it before
// anything has loaded.
import {
  type Appearance,
  appearanceCss,
  cleanAppearance,
  fontOf,
  fontUrl,
  STANDARD,
} from "@crm/shared/appearance";
import { useSyncExternalStore } from "react";
import { type Background, backgroundById } from "./backgrounds";

const CHOICE = "appearance";
/** The finished stylesheet and font address, read by the script in index.html. */
const PAINT = "appearance-paint";

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked (private mode)
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // still applies until the page is closed
  }
};

/**
 * What someone sees who has chosen nothing, in a company that has chosen nothing: the standard look.
 * A sidebar background picked on this device, before looks were kept per person, still shows.
 */
export function deviceStandard(): Appearance {
  const picked = read("app-background");
  if (!picked || read("sidebar-gradient") === "off") return STANDARD;
  return cleanAppearance({ ...STANDARD, sidebar: true, background: picked });
}

function stored(): Appearance {
  const saved = read(CHOICE);
  if (!saved) return deviceStandard();
  try {
    return cleanAppearance(JSON.parse(saved));
  } catch {
    return deviceStandard();
  }
}

let current = stored();
/** A choice is on its way to the server, so what the server says meanwhile is old. */
export const saving = { on: false };
const listeners = new Set<() => void>();

/** Add a font to the page, once. */
export function loadFont(href: string | null) {
  if (!href || document.querySelector(`link[href="${CSS.escape(href)}"]`)) return;
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href }));
}

export function applyAppearance(next: Appearance) {
  current = next;
  const css = appearanceCss(next);
  const font = fontUrl(fontOf(next));
  let style = document.getElementById("appearance");
  if (!style) {
    style = Object.assign(document.createElement("style"), { id: "appearance" });
    document.head.append(style);
  }
  style.textContent = css;
  loadFont(font);
  write(CHOICE, JSON.stringify(next));
  write(PAINT, JSON.stringify({ css, font }));
  for (const l of listeners) l();
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

export const useSidebarGradient = () => useAppearance().sidebar;
/** Behind the sidebar, when it is on. */
export const useBackground = (): Background => backgroundById(useAppearance().background);

/** Once someone has made a choice, what this browser remembered from before no longer counts. */
export function forgetOldSettings() {
  try {
    localStorage.removeItem("sidebar-gradient");
    localStorage.removeItem("app-background");
  } catch {
    // storage blocked: there is nothing to forget
  }
}
