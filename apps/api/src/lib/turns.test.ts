import { describe, expect, test } from "bun:test";
import { AppError } from "./errors";
import { turns } from "./turns";

/** A job the test finishes by hand, and a record of when it started. */
function gate() {
  let open!: () => void;
  let fail!: (err: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { done, open, fail };
}

const tick = () => new Promise<void>((r) => queueMicrotask(r)).then(() => Promise.resolve());
async function settle() {
  for (let i = 0; i < 10; i++) await tick();
}

describe("turns", () => {
  test("never more than atOnce run together, and every job finishes", async () => {
    const run = turns({ atOnce: 2, maxWaiting: 40, message: "busy" });
    let running = 0;
    let most = 0;
    const gates = Array.from({ length: 10 }, gate);
    const jobs = gates.map((g) =>
      run(async () => {
        running += 1;
        most = Math.max(most, running);
        await g.done;
        running -= 1;
      }),
    );
    for (const g of gates) {
      await settle();
      expect(running).toBeLessThanOrEqual(2);
      g.open();
    }
    await Promise.all(jobs);
    expect(most).toBe(2);
    expect(running).toBe(0);
  });

  test("jobs start in the order they were queued", async () => {
    const run = turns({ atOnce: 1, maxWaiting: 40, message: "busy" });
    const started: number[] = [];
    const gates = Array.from({ length: 4 }, gate);
    const jobs = gates.map((g, i) =>
      run(async () => {
        started.push(i);
        await g.done;
      }),
    );
    for (const g of gates) {
      await settle();
      g.open();
    }
    await Promise.all(jobs);
    expect(started).toEqual([0, 1, 2, 3]);
  });

  test("a full waiting list refuses at once with 429", async () => {
    const run = turns({ atOnce: 1, maxWaiting: 1, message: "The server is busy." });
    const g = gate();
    const first = run(() => g.done);
    const second = run(async () => {});
    let refused: unknown;
    await run(async () => {}).catch((err) => {
      refused = err;
    });
    expect(refused).toBeInstanceOf(AppError);
    expect((refused as AppError).status).toBe(429);
    expect((refused as AppError).message).toBe("The server is busy.");
    g.open();
    await Promise.all([first, second]);
  });

  test("a job that throws frees its turn for the next", async () => {
    const run = turns({ atOnce: 1, maxWaiting: 5, message: "busy" });
    const g = gate();
    const failing = run(() => g.done);
    let ran = false;
    const next = run(async () => {
      ran = true;
    });
    g.fail(new Error("python crashed"));
    await expect(failing).rejects.toThrow("python crashed");
    await next;
    expect(ran).toBe(true);
    // and the turn is free again afterwards
    await run(async () => {});
  });
});
