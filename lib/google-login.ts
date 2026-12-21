import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { pkceS256 } from "./oauth.ts";

export const GOOGLE_CALLBACK = "/auth/google/callback";
export const GOOGLE_COOKIE = "__Host-fz_google";
export const GOOGLE_TTL = 300;
const ISSUER = "https://accounts.google.com";
const KEYS = "https://www.googleapis.com/oauth2/v3/certs";

export type GoogleEnv = {
  GOOGLE_SIGNIN_CLIENT_ID?: string;
  GOOGLE_SIGNIN_CLIENT_SECRET?: string;
  GOOGLE_SIGNIN_CALLBACK?: string;
  GOOGLE_SIGNIN_LINKS?: string;
};

export function googleConfig(env: GoogleEnv, origin: string) {
  const id = env.GOOGLE_SIGNIN_CLIENT_ID?.trim();
  const secret = env.GOOGLE_SIGNIN_CLIENT_SECRET?.trim();
  const callback = env.GOOGLE_SIGNIN_CALLBACK?.trim();
  if (!id || !secret || !origin.startsWith("https://") || callback !== origin + GOOGLE_CALLBACK) return null;
  return { id, secret, callback };
}

export function linkedAccount(env: GoogleEnv, sub: string) {
  try {
    const map: unknown = JSON.parse(env.GOOGLE_SIGNIN_LINKS ?? "{}");
    if (!map || typeof map !== "object" || Array.isArray(map) || !Object.hasOwn(map, sub)) return null;
    const uid = (map as Record<string, unknown>)[sub];
    return typeof uid === "string" && /^fk_[a-f0-9]{40}$/.test(uid) ? uid : null;
  } catch { return null; }
}

type Config = NonNullable<ReturnType<typeof googleConfig>>;
type Flow = { verifier: string; nonce: string };

export async function googleAuthorization(config: Config, state: string, flow: Flow) {
  const url = new URL(ISSUER + "/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.id, redirect_uri: config.callback, scope: "openid", response_type: "code",
    state, nonce: flow.nonce, code_challenge: await pkceS256(flow.verifier), code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return url.toString();
}

const remoteKeys = createRemoteJWKSet(new URL(KEYS), { timeoutDuration: 5000 });

export async function googleSubject(config: Config, code: string, flow: Flow, now: number, fetcher?: typeof fetch) {
  const res = await (fetcher ?? fetch)("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ client_id: config.id, client_secret: config.secret,
      redirect_uri: config.callback, grant_type: "authorization_code", code, code_verifier: flow.verifier }),
  });
  if (!res.ok) return null;
  const { id_token } = await res.json() as { id_token?: unknown };
  if (typeof id_token !== "string" || id_token.length > 16000) return null;
  const keys = fetcher ? createRemoteJWKSet(new URL(KEYS), { [customFetch]: fetcher, timeoutDuration: 5000 }) : remoteKeys;
  const { payload } = await jwtVerify(id_token, keys, {
    algorithms: ["RS256"], issuer: [ISSUER, "accounts.google.com"], audience: config.id,
    currentDate: new Date(now), requiredClaims: ["iss", "aud", "sub", "iat", "exp", "nonce"], maxTokenAge: GOOGLE_TTL,
  });
  if (payload.aud !== config.id || (payload.azp !== undefined && payload.azp !== config.id)
      || payload.nonce !== flow.nonce || typeof payload.sub !== "string" || !/^[0-9]{1,255}$/.test(payload.sub)) return null;
  return payload.sub;
}
