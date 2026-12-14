// Encrypts the Google refresh tokens kept in calendar_connections (AES-256-GCM, Web Crypto). The
// key is derived from SESSION_SECRET, so no extra setting is needed; changing SESSION_SECRET means
// everyone reconnects Google Calendar (the same moment every session ends anyway).
import { env } from "../../env";

const enc = new TextEncoder();
const b64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(new Uint8Array(bytes)).toString("base64url");
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));

let cached: Promise<CryptoKey> | null = null;
function key() {
  cached ??= (async () => {
    // HMAC as a key-derivation step: a separate key for this purpose, never the secret itself.
    const secret = await crypto.subtle.importKey(
      "raw",
      enc.encode(env.SESSION_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const raw = await crypto.subtle.sign(
      "HMAC",
      secret,
      enc.encode("quantumloop-crm/calendar-refresh-token"),
    );
    return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  })();
  return cached;
}

export async function seal(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), enc.encode(plain));
  return `v1.${b64(iv)}.${b64(body)}`;
}

/** The plain text, or null when it cannot be decrypted (wrong key or tampered). */
export async function unseal(sealed: string): Promise<string | null> {
  const [version, iv, body] = sealed.split(".");
  if (version !== "v1" || !iv || !body) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await key(), unb64(body));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
