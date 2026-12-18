// Authenticator-app codes (RFC 6238: SHA-1, 6 digits, 30 seconds — what every app supports).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_MS = 30_000;

export function newSecret() {
  let bits = "";
  for (const b of randomBytes(20)) bits += b.toString(2).padStart(8, "0");
  return bits
    .match(/.{5}/g)!
    .map((g) => ALPHABET[Number.parseInt(g, 2)])
    .join("");
}

function decode(secret: string) {
  let bits = "";
  for (const ch of secret) bits += ALPHABET.indexOf(ch).toString(2).padStart(5, "0");
  return new Uint8Array(bits.match(/.{8}/g)!.map((g) => Number.parseInt(g, 2)));
}

export const stepAt = (now: Date) => Math.floor(now.getTime() / STEP_MS);

export function codeAt(secret: string, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", decode(secret)).update(new Uint8Array(counter)).digest();
  const at = mac[19]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The time step a code belongs to (one step either side allowed for a slow clock), or null. */
export function matchStep(secret: string, code: string, now = new Date()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const bytes = (s: string) => new TextEncoder().encode(s);
  for (const step of [0, -1, 1].map((d) => stepAt(now) + d))
    if (timingSafeEqual(bytes(codeAt(secret, step)), bytes(code))) return step;
  return null;
}
