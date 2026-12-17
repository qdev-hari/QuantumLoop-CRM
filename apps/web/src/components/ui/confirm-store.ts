import { useSyncExternalStore } from "react";

type Request = {
  title: string;
  description?: string;
  body?: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  /** Ask for a line of text as well; it can't be left empty. */
  reason?: { label: string };
};

let current: (Request & { resolve: (ok: boolean, reason?: string) => void }) | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const create = {
  /** The reason typed, or null when they changed their mind. */
  askReason(req: Request & { reason: { label: string } }): Promise<string | null> {
    current?.resolve(false);
    return new Promise((resolve) => {
      current = { ...req, resolve: (ok, reason) => resolve(ok && reason ? reason : null) };
      emit();
    });
  },
  ask(req: Request): Promise<boolean> {
    current?.resolve(false);
    return new Promise((resolve) => {
      current = { ...req, resolve };
      emit();
    });
  },
  resolve(ok: boolean, reason?: string) {
    const c = current;
    current = null;
    emit();
    c?.resolve(ok, reason);
  },
  useState() {
    return useSyncExternalStore(
      (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      () => current,
    );
  },
};
