// Limits and small helpers shared by the Worker and its Durable Objects.
export const PROTOCOL = 'frosted-relay-v1';

export const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const CLOCK_SLACK = 5 * MINUTE;

export const MAX_PAYLOAD = 256 * 1024;       // one sealed message
export const MAX_PROFILE = 64 * 1024;        // one sealed profile
export const MAX_JSON = 32 * 1024;           // any other request
export const MAX_CARD = 16 * 1024;           // a room's sealed name and key, in base64
export const MAX_TTL = 14 * DAY / SECOND;    // seconds a message may wait for its phone
export const MAX_QUEUE = 1000;               // messages waiting for one phone
export const MAX_QUEUE_BYTES = 16 * 1024 * 1024;
export const MAX_TOKENS = 1024;              // permissions to write to one phone
export const MAX_MEMBERS = 64;

export const DEVICE = /^[0-9a-f]{64}$/;      // SHA-256 of a phone's public key
export const HASH = /^[0-9a-f]{64}$/;
export const SECRET = /^[0-9a-f]{64}$/;
export const ROOM = /^[0-9a-f]{32}$/;
export const MESSAGE_ID = /^[0-9a-f]{32}$/;

const encoder = new TextEncoder();
export const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export async function sha256(data) {
  return hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : data));
}

/** Compares two hashes without revealing where they differ. */
export function same(a, b) {
  const left = encoder.encode(a), right = encoder.encode(b);
  return left.length === right.length && crypto.subtle.timingSafeEqual(left, right);
}

// Android signs in DER; WebCrypto wants the two 32-byte halves side by side.
function rawSignature(der) {
  const out = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    if (der[at] !== 2) throw new Error('not DER');
    const part = der.slice(at + 2, at + 2 + der[at + 1]);
    const trimmed = part.slice(Math.max(0, part.length - 32));
    out.set(trimmed, end - trimmed.length);
    at += 2 + der[at + 1];
  }
  return out;
}

/** The phone's id if this key signed these lines, otherwise null. */
export async function signer(publicKey, signature, lines) {
  try {
    const spki = fromBase64(publicKey);
    const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const good = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
      rawSignature(fromBase64(signature)), encoder.encode([PROTOCOL, ...lines].join('\n')));
    return good ? await sha256(spki) : null;
  } catch {
    return null; // a malformed key or signature is simply not good
  }
}

/** Allows `max` uses per minute for each name. Held in memory, so it forgets when the object sleeps. */
export class PerMinute {
  #uses = new Map();
  allow(name, max) {
    const minute = Math.floor(Date.now() / MINUTE);
    const use = this.#uses.get(name);
    if (use?.minute === minute) return ++use.count <= max;
    if (this.#uses.size > 2000) this.#uses.clear();
    this.#uses.set(name, { minute, count: 1 });
    return true;
  }
}

export const idleLimit = (env) => (Number(env.KEEP_IDLE_DAYS) || 180) * DAY;
