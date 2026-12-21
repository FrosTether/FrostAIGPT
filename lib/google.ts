// Sign in with Google (Jacob, Dec 20: Google sign-in for Cookie).
// Google is a second way into an account that already exists: you sign in with your sound key
// once, link your Google account, and after that "Sign in with Google" works on that address.
// It never creates accounts, so invites and the owner's approval still decide who gets in.
//
// Flow: OpenID Connect authorization code with PKCE. The ID token comes straight from Google's
// token endpoint over TLS, so its claims are checked (issuer, audience, nonce, expiry) without
// fetching Google's signing keys (OpenID Connect Core 3.1.3.7).

export const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
export const STATE_MS = 10 * 60_000;
export const STATE_COOKIE = "fz_gstate";

export interface GoogleEnv { GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string }
export function googleReady(env: GoogleEnv): boolean {
  return typeof env.GOOGLE_CLIENT_ID === "string" && /^[\w.-]+\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID.trim())
    && typeof env.GOOGLE_CLIENT_SECRET === "string" && env.GOOGLE_CLIENT_SECRET.trim().length >= 10;
}

/** Where to go after Google: only this site's own pages. */
export function safeNext(v: unknown): string {
  return typeof v === "string" && /^\/(cookie|chat|portal)?$/.test(v) ? v : "/cookie";
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function s256(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export function authUrl(o: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string; hint?: string }): string {
  const u = new URL(GOOGLE_AUTH);
  u.search = new URLSearchParams({
    client_id: o.clientId, redirect_uri: o.redirectUri, response_type: "code", scope: "openid email",
    state: o.state, nonce: o.nonce, code_challenge: o.challenge, code_challenge_method: "S256", prompt: "select_account",
  }).toString();
  return u.toString();
}

export interface GoogleClaims { sub: string; email: string | null }
/** Reads and checks the ID token's claims. Returns null if anything is off. */
export function checkIdToken(idToken: unknown, o: { clientId: string; nonce: string; now: number }): GoogleClaims | null {
  if (typeof idToken !== "string") return null;
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  let c: any;
  try { c = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(parts[1].length / 4) * 4, "="))); } catch { return null; }
  if (c.iss !== "https://accounts.google.com" && c.iss !== "accounts.google.com") return null;
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(o.clientId)) return null;
  if (aud.length > 1 && c.azp !== o.clientId) return null;
  if (c.nonce !== o.nonce) return null;
  if (typeof c.exp !== "number" || c.exp * 1000 < o.now - 60_000) return null;
  if (typeof c.sub !== "string" || !/^[\w-]{1,255}$/.test(c.sub)) return null;
  const email = typeof c.email === "string" && c.email_verified === true ? c.email.slice(0, 254) : null;
  return { sub: c.sub, email };
}
