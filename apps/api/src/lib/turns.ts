// Work that may only run a few at a time, with a short waiting list. Each Python job (a PDF, a photo
// re-encode) is its own process, and the whole service has 300 MB (deploy/quantumloop-crm-v2.service),
// so they take turns. The logic is the same as passwordWork in passwords.ts.
import { AppError } from "./errors";

type Turns = { atOnce: number; maxWaiting: number; message: string };

export function turns({ atOnce, maxWaiting, message }: Turns) {
  const waiting: Array<() => void> = [];
  let running = 0;
  /**
   * Run `fn` when a turn is free. When every turn is taken and the waiting list is full, refuse at
   * once instead of queueing without end.
   */
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (running >= atOnce) {
      if (waiting.length >= maxWaiting) throw new AppError(429, message);
      // Whoever finishes hands its turn straight over, so `running` does not change here and a
      // newcomer cannot take the turn in between.
      await new Promise<void>((turn) => waiting.push(turn));
    } else running += 1;
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

/** Every Python process the server starts: PDFs and photo re-encoding share these two turns. */
export const pythonWork = turns({
  atOnce: 2,
  maxWaiting: 40,
  message: "The server is busy making files. Try again in a moment.",
});
