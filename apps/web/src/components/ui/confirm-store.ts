import { useSyncExternalStore } from "react";

type Request = {
  title: string;
  description?: string;
  body?: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
};

let current: (Request & { resolve: (ok: boolean) => void }) | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const create = {
  ask(req: Request): Promise<boolean> {
    current?.resolve(false);
    return new Promise((resolve) => {
      current = { ...req, resolve };
      emit();
    });
  },
  resolve(ok: boolean) {
    const c = current;
    current = null;
    emit();
    c?.resolve(ok);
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
