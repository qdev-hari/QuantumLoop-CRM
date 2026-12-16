// Google OpenID Connect, authorization-code flow with PKCE. The ID token is taken straight from
// Google's token endpoint over TLS using our client secret, so per OIDC Core 3.1.3.7 its signature
// need not be re-verified; issuer, audience and expiry still are.
import { env } from "../env";
import { currentTenant } from "../tenancy/context";
import { stateFor } from "../tenancy/middleware";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

export function redirectUri() {
  return env.GOOGLE_REDIRECT_URI.trim() || `${env.APP_URL.replace(/\/$/, "")}/api/auth/google/callback`;
}

function b64url(bytes: Uint8Array) {
  return Buffer.from(bytes).toString("base64url");
}

export async function startGoogle() {
  const state = stateFor(b64url(crypto.getRandomValues(new Uint8Array(24))), currentTenant().slug);
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), state, verifier };
}

export type GoogleProfile = { email: string; sub: string; emailVerified: boolean; name: string };

export async function finishGoogle(code: string, verifier: string): Promise<GoogleProfile> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error(`token endpoint ${res.status}`);
  const body = (await res.json()) as { id_token?: string };
  if (!body.id_token) throw new Error("no id_token");
  const payload = JSON.parse(
    Buffer.from(body.id_token.split(".")[1] ?? "", "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  if (!ISSUERS.has(String(payload.iss))) throw new Error("bad issuer");
  const aud = payload.aud;
  if (aud !== env.GOOGLE_CLIENT_ID && !(Array.isArray(aud) && aud.includes(env.GOOGLE_CLIENT_ID)))
    throw new Error("bad audience");
  if (typeof payload.exp !== "number" || payload.exp * 1000 < Date.now() - 60_000) throw new Error("expired");
  const verified = payload.email_verified;
  return {
    email: String(payload.email ?? "")
      .trim()
      .toLowerCase(),
    sub: String(payload.sub ?? "").trim(),
    emailVerified: [true, "true", "True", 1, "1"].includes(verified as never),
    name: String(payload.name ?? "").trim(),
  };
}
