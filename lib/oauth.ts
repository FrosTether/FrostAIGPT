// OAuth 2.1 (authorization code + PKCE S256, dynamic client registration) so ChatGPT
// (and Claude) can connect to FrozenGPT's MCP server for a signed-in person.
// Stateless: clients, codes and tokens are HMAC-signed blobs keyed from FINUX_VAULT,
// so no new tables are needed. People approve in the app, after sound-key sign-in.

const enc = new TextEncoder();
const b64u = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

export const SCOPE = "frozengpt";
export const CODE_MS = 120_000;
export const ACCESS_MS = 3_600_000;
export const REFRESH_MS = 30 * 86_400_000;
export const REQUEST_MS = 15 * 60_000;

/** Where an OAuth client may send people back to. Only ChatGPT and Claude, over https. */
const REDIRECT_HOSTS = new Set(["chatgpt.com", "chat.openai.com", "claude.ai", "claude.com"]);
export function allowedRedirect(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && REDIRECT_HOSTS.has(u.hostname) && !u.username && !u.password && !u.hash ? u.toString() : null;
  } catch { return null; }
}

async function hmacKey(vaultHex: string): Promise<CryptoKey> {
  if (!/^[0-9a-fA-F]{64}$/.test(vaultHex)) throw new Error("FINUX_VAULT must be 32 bytes of hex");
  const raw = Uint8Array.from(vaultHex.match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export type Blob =
  | { t: "client"; r: string[]; n: string }
  | { t: "req"; c: string; r: string; ch: string; st: string; res: string; exp: number }
  | { t: "code"; u: string; c: string; r: string; ch: string; res: string; exp: number }
  | { t: "at"; u: string; res: string; exp: number }
  | { t: "rt"; u: string; c: string; res: string; exp: number };

export async function signBlob(vaultHex: string, b: Blob): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify(b)));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(vaultHex), enc.encode(`fz-oauth|${body}`)));
  return `${body}.${b64u(mac)}`;
}

export async function openBlob<T extends Blob["t"]>(vaultHex: string, token: unknown, t: T, now: number): Promise<Extract<Blob, { t: T }> | null> {
  if (typeof token !== "string" || token.length > 4000) return null;
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(vaultHex), unb64u(mac), enc.encode(`fz-oauth|${body}`));
    if (!ok) return null;
    const b = JSON.parse(new TextDecoder().decode(unb64u(body)));
    if (b?.t !== t) return null;
    if ("exp" in b && !(typeof b.exp === "number" && b.exp > now)) return null;
    return b;
  } catch { return null; }
}

export async function pkceS256(verifier: string): Promise<string> {
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));
}

export const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
export const CHALLENGE_RE = /^[A-Za-z0-9\-_]{43}$/;
