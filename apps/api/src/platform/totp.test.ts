import { expect, test } from "bun:test";
import { codeAt, matchStep, newSecret, stepAt } from "./totp";

// RFC 6238 appendix B, SHA-1, last six digits. The secret is "12345678901234567890" in base32.
const RFC = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
test("matches the published test values", () => {
  for (const [seconds, code] of [
    [59, "287082"],
    [1111111109, "081804"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ] as const)
    expect(codeAt(RFC, stepAt(new Date(seconds * 1000)))).toBe(code);
});

test("allows one step of clock drift and no more", () => {
  const secret = newSecret();
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  const now = new Date();
  const step = stepAt(now);
  for (const d of [-1, 0, 1]) expect(matchStep(secret, codeAt(secret, step + d), now)).toBe(step + d);
  expect(matchStep(secret, codeAt(secret, step + 5), now)).not.toBe(step + 5);
  expect(matchStep(secret, "12345", now)).toBeNull();
});
