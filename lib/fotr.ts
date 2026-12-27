// fOTR sound keys: a user's signing key, locked with their passphrase and
// carried as an fOTR waveform (WAV file).
//
// Waveform is exactly the fOTR v0.1.0 spec served at fotr.finux.tech/protocol.json:
//   PCM16 mono 48000 Hz, 1000 Hz BPSK, 48 samples per bit, MSB first.
//   A 1 bit is the inverted sine, a 0 bit the upright sine, amplitude 16000.
//
// What the fOTR demo leaves out (its key is thrown away) is made real here:
// the AES-256-GCM key is derived from the user's passphrase (PBKDF2-SHA-256),
// so the same WAV plus the same passphrase unlocks the same identity on any
// device. Packet layout (all of it is inside the waveform):
//
//   "FOTR" | version=1 | kdf=1 (PBKDF2-SHA256) | alg=1 (ECDSA P-256)
//   | iterations u32 BE | salt[16] | nonce[12] | AES-GCM(ciphertext+tag)
//
// The header bytes before the nonce are bound as AES-GCM additional data, so
// changing any of them makes decryption fail.
//
// Only standard Web Crypto primitives are used. This has NOT been audited.

import { identifyWireProfile } from "./fotr-wire.ts";

export const SAMPLE_RATE = 48000;
export const SAMPLES_PER_BIT = 48;
export const AMPLITUDE = 16000;
export const MAGIC = [0x46, 0x4f, 0x54, 0x52]; // "FOTR"
export const VERSION = 1;
export const KDF_PBKDF2_SHA256 = 1;
export const ALG_ECDSA_P256 = 1;
export const DEFAULT_ITERATIONS = 600_000;
export const MIN_ITERATIONS = 100_000;
export const MAX_ITERATIONS = 5_000_000;
const HEADER_LEN = 4 + 1 + 1 + 1 + 4 + 16; // up to and including salt
const NONCE_LEN = 12;

const te = new TextEncoder();

export const b64 = (u: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const hex = (u: Uint8Array): string => Array.from(u, (x) => x.toString(16).padStart(2, "0")).join("");

// ---------- waveform ----------

/** Encode bytes as an fOTR WAV file (44-byte header + PCM16 samples). */
export function encodeWave(bytes: Uint8Array): ArrayBuffer {
  const n = bytes.length * 8 * SAMPLES_PER_BIT;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const s = (p: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(p + i, t.charCodeAt(i)); };
  s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVE");
  s(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true); v.setUint32(28, SAMPLE_RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  s(36, "data"); v.setUint32(40, n * 2, true);
  for (let j = 0; j < bytes.length * 8; j++) {
    const bit = (bytes[j >> 3] >> (7 - (j % 8))) & 1;
    for (let i = 0; i < SAMPLES_PER_BIT; i++) {
      v.setInt16(44 + 2 * (j * SAMPLES_PER_BIT + i), Math.round(AMPLITUDE * Math.sin((i * Math.PI) / 24) * (bit ? -1 : 1)), true);
    }
  }
  return buf;
}

export class SoundKeyError extends Error {}

/**
 * Decode an fOTR WAV back to bytes. Walks RIFF chunks (so a WAV with extra
 * chunks still works), insists on the exact fOTR format, and rejects audio
 * whose bits are too weak to read confidently (re-recorded or compressed).
 */
export function decodeWave(buf: ArrayBuffer): Uint8Array {
  if (buf.byteLength < 44 || buf.byteLength > 4_000_000) throw new SoundKeyError("That file isn't an fOTR sound key.");
  const v = new DataView(buf);
  const tag = (p: number) => String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new SoundKeyError("That file isn't a WAV file.");
  if (v.getUint32(4, true) !== buf.byteLength - 8) throw new SoundKeyError("This WAV container is cut short or damaged.");
  let fmtSeen = false, fmtOk = false, dataOff = -1, dataLen = 0;
  for (let p = 12; p < buf.byteLength;) {
    if (buf.byteLength - p < 8) throw new SoundKeyError("This WAV has a truncated chunk header.");
    const id = tag(p), len = v.getUint32(p + 4, true);
    const next = p + 8 + len + (len & 1);
    if (next > buf.byteLength) throw new SoundKeyError("This WAV has a truncated chunk.");
    if (id === "fmt ") {
      if (fmtSeen || dataOff >= 0) throw new SoundKeyError("This WAV has an ambiguous format chunk.");
      fmtSeen = true;
      fmtOk = len >= 16 && v.getUint16(p + 8, true) === 1 && v.getUint16(p + 10, true) === 1 &&
        v.getUint32(p + 12, true) === SAMPLE_RATE && v.getUint32(p + 16, true) === SAMPLE_RATE * 2 &&
        v.getUint16(p + 20, true) === 2 && v.getUint16(p + 22, true) === 16;
    } else if (id === "data") {
      if (!fmtSeen || dataOff >= 0) throw new SoundKeyError("This WAV has an ambiguous data chunk.");
      dataOff = p + 8; dataLen = len;
    }
    p = next;
  }
  if (!fmtOk) throw new SoundKeyError("This WAV isn't in fOTR format (16-bit mono 48 kHz). Use the original file, not a re-recording.");
  const bitBytes = SAMPLES_PER_BIT * 2;
  if (dataOff < 0 || dataLen === 0 || dataLen % (bitBytes * 8) !== 0) throw new SoundKeyError("This sound key is cut short or damaged.");
  const out = new Uint8Array(dataLen / (bitBytes * 8));
  // A clean bit correlates to about AMPLITUDE * 24; anything far below that is noise.
  const minConfidence = AMPLITUDE * 24 * 0.5;
  for (let j = 0; j < out.length * 8; j++) {
    let sum = 0;
    for (let i = 0; i < SAMPLES_PER_BIT; i++) sum += v.getInt16(dataOff + 2 * (j * SAMPLES_PER_BIT + i), true) * Math.sin((i * Math.PI) / 24);
    if (Math.abs(sum) < minConfidence) throw new SoundKeyError("This sound key is damaged. Use the original WAV file.");
    if (sum < 0) out[j >> 3] |= 1 << (7 - (j % 8));
  }
  return out;
}

// ---------- passphrase lock ----------

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", te.encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Lock a PKCS#8 private key with a passphrase; returns the packet that goes in the waveform. */
export async function lockKey(pkcs8: Uint8Array, passphrase: string, iterations = DEFAULT_ITERATIONS): Promise<Uint8Array> {
  if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) throw new SoundKeyError("Bad iteration count.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_LEN));
  const header = new Uint8Array(HEADER_LEN);
  header.set(MAGIC, 0);
  header[4] = VERSION; header[5] = KDF_PBKDF2_SHA256; header[6] = ALG_ECDSA_P256;
  new DataView(header.buffer).setUint32(7, iterations, false);
  header.set(salt, 11);
  const key = await deriveKey(passphrase, salt, iterations);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: header }, key, pkcs8 as BufferSource));
  const packet = new Uint8Array(HEADER_LEN + NONCE_LEN + ct.length);
  packet.set(header, 0); packet.set(nonce, HEADER_LEN); packet.set(ct, HEADER_LEN + NONCE_LEN);
  return packet;
}

/** Unlock a packet with the passphrase; returns the PKCS#8 private key bytes. */
export async function unlockKey(packet: Uint8Array, passphrase: string): Promise<Uint8Array> {
  if (packet.length < HEADER_LEN + NONCE_LEN + 17) throw new SoundKeyError("This sound key is cut short or damaged.");
  for (let i = 0; i < 4; i++) if (packet[i] !== MAGIC[i]) throw new SoundKeyError("That audio isn't an fOTR sound key.");
  if (identifyWireProfile(packet) !== "fotr1-key-container") {
    throw new SoundKeyError("This sound key was made by a newer version. Update the page and try again.");
  }
  const iterations = new DataView(packet.buffer, packet.byteOffset).getUint32(7, false);
  if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) throw new SoundKeyError("This sound key is damaged.");
  const header = packet.slice(0, HEADER_LEN);
  const key = await deriveKey(passphrase, packet.slice(11, 27), iterations);
  try {
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: packet.slice(HEADER_LEN, HEADER_LEN + NONCE_LEN), additionalData: header },
      key,
      packet.slice(HEADER_LEN + NONCE_LEN),
    ));
  } catch {
    throw new SoundKeyError("Wrong passphrase, or the sound key was changed.");
  }
}

// ---------- identity ----------

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;

export async function userIdFromSpki(spki: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", spki as BufferSource));
  return "fk_" + hex(d).slice(0, 40);
}

export interface Identity {
  userId: string;
  publicKeySpki: Uint8Array;
  signingKey: CryptoKey; // non-extractable
}

async function identityFromPkcs8(pkcs8: Uint8Array): Promise<Identity> {
  const full = await crypto.subtle.importKey("pkcs8", pkcs8 as BufferSource, ECDSA, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", full);
  const pub = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true }, ECDSA, true, ["verify"]);
  const publicKeySpki = new Uint8Array(await crypto.subtle.exportKey("spki", pub));
  const signingKey = await crypto.subtle.importKey("pkcs8", pkcs8 as BufferSource, ECDSA, false, ["sign"]);
  return { userId: await userIdFromSpki(publicKeySpki), publicKeySpki, signingKey };
}

/** Make a new identity on this device and its sound key WAV. */
export async function createSoundKey(passphrase: string, iterations = DEFAULT_ITERATIONS): Promise<Identity & { wav: ArrayBuffer }> {
  const pair = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  try {
    const wav = encodeWave(await lockKey(pkcs8, passphrase, iterations));
    // Prove the file round-trips before anyone relies on it.
    const back = await unlockKey(decodeWave(wav), passphrase);
    if (hex(back) !== hex(pkcs8)) throw new SoundKeyError("Sound key self-check failed.");
    back.fill(0);
    return { ...(await identityFromPkcs8(pkcs8)), wav };
  } finally {
    pkcs8.fill(0);
  }
}

/** Load a sound key WAV with its passphrase. */
export async function openSoundKey(wav: ArrayBuffer, passphrase: string): Promise<Identity> {
  const pkcs8 = await unlockKey(decodeWave(wav), passphrase);
  try {
    return await identityFromPkcs8(pkcs8);
  } finally {
    pkcs8.fill(0);
  }
}

/** The exact bytes a user signs to answer a server challenge. Bound to the site host. */
export function challengeMessage(purpose: "register" | "login" | "admin", challengeId: string, nonce: string, host: string): Uint8Array {
  return te.encode(`finux-build|fotr-auth|v1|${purpose}|${challengeId}|${nonce}|${host}`);
}

export async function sign(key: CryptoKey, msg: Uint8Array): Promise<string> {
  return b64(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, msg as BufferSource)));
}

/** Server side: check a P1363 ECDSA P-256 signature against a stored SPKI public key. */
export async function verify(spkiB64: string, sigB64: string, msg: Uint8Array): Promise<boolean> {
  try {
    const pub = await crypto.subtle.importKey("spki", unb64(spkiB64) as BufferSource, ECDSA, false, ["verify"]);
    const sig = unb64(sigB64);
    if (sig.length !== 64) return false;
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, sig as BufferSource, msg as BufferSource);
  } catch {
    return false;
  }
}
