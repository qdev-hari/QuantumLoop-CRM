// Hashing and checking passwords (argon2id). Each one takes 64 MB while it runs, and the whole
// service has 300 MB (deploy/quantumloop-crm-v2.service), so only a couple ever run together: the rest
// wait their turn, and past a point are told to try again. Never call Bun.password directly.
import { AppError } from "./errors";

/** How many run at once: 2 × 64 MB on top of what the app itself uses. */
export const AT_ONCE = 2;
/** How many may wait. More than this is not people signing in. */
export const MAX_WAITING = 100;

const waiting: Array<() => void> = [];
let running = 0;
let most = 0;

/** For tests: the most that ran together since the last call. */
export function mostAtOnce() {
  const seen = most;
  most = 0;
  return seen;
}

type Work = {
  hash: (password: string) => Promise<string>;
  verify: (password: string, hash: string) => Promise<boolean>;
};
const work: Work = {
  hash: (password) => Bun.password.hash(password, { algorithm: "argon2id" }),
  // A stored hash that cannot be read is a wrong password, not a crash.
  verify: (password, hash) => Bun.password.verify(password, hash).catch(() => false),
};

/**
 * Do something that hashes or checks a password, in turn. A sign-in counts its failed attempts and
 * checks the password inside one turn, so requests sent together cannot all pass the count first.
 * The wait is an `await` in the caller's own code, so it is still in its company when its turn comes.
 */
export async function passwordWork<T>(fn: (work: Work) => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) {
    if (waiting.length >= MAX_WAITING)
      throw new AppError(429, "Too many people are signing in at once. Try again in a moment.");
    // Whoever finishes hands its turn straight over, so `running` does not change here.
    await new Promise<void>((turn) => waiting.push(turn));
  } else running += 1;
  most = Math.max(most, running);
  try {
    return await fn(work);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

export const hashPassword = (password: string) => passwordWork((w) => w.hash(password));
export const verifyPassword = (password: string, hash: string) =>
  passwordWork((w) => w.verify(password, hash));
