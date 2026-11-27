// Small hooks and helpers shared by the CRM screens (leads, companies, search, activity).
import { useEffect, useRef, useState } from "react";

export function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Calls `onVisible` whenever the returned element scrolls near the viewport (infinite lists). */
export function useSentinel(onVisible: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && cb.current(), {
      rootMargin: "600px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [enabled]);
  return ref;
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() =>
    typeof window === "undefined" ? false : window.matchMedia(query).matches,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const on = () => setMatches(mql.matches);
    on();
    mql.addEventListener("change", on);
    return () => mql.removeEventListener("change", on);
  }, [query]);
  return matches;
}

/** Phones are below 640px (BUILDING.md breakpoints). */
export const usePhone = () => useMediaQuery("(max-width: 639px)");

/** Comma-separated tags as a clean list. */
export function splitTags(tags: string | null | undefined) {
  return String(tags ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Keep a value in a URL search param: blank becomes undefined so it drops out of the URL. */
export const orUndef = (v: string | null | undefined) => (v?.trim() ? v.trim() : undefined);
