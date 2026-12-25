// Password-locked backup file: everything needed to bring the key back (the 25 words and
// the 53 bytes of the key sound), sealed with AES-256-GCM under Argon2id(password), the
// same cost as the key sound (t 3, 64 MiB). The user saves it wherever they like, usually
// Google Drive from the phone's save menu. File + password = the whole key, so the password
// has to be a good one; the file alone, without the password, opens nothing.
import { argon2idAsync } from './mqoin/vendor/pq.js';
import { ARGON, hex, unhex, normalizePhrase, unlockSeed, KINDS } from './mqoin/sine4.js';
import { servicesFor } from './master.js';

export const FORMAT = 'qoinme-backup-1';
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (u8) => { let s = ''; for (const c of u8) s += String.fromCharCode(c); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function passwordProblem(pw) {
  if (pw.length < 12) return 'Use a password of at least 12 characters.';
  if (/^(.)\1+$/.test(pw)) return 'That password is one character repeated.';
  if (/^(0123456789|1234567890|password|qwerty)/i.test(pw)) return 'That password is too easy to guess.';
  return null;
}

async function aesKey(password, salt) {
  const raw = await argon2idAsync(enc.encode(password.normalize('NFC')), salt, { ...ARGON, dkLen: 32 });
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  raw.fill(0);
  return key;
}

// body: the 53 bytes the key sound carries. seed: its unlocked seed (for the address label).
export async function seal({ phrase, body, seed }, password) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const address = servicesFor(seed).qoinAddress;
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = enc.encode(JSON.stringify({ phrase, key: hex(body) }));
  const key = await aesKey(password, salt);
  const aad = enc.encode(FORMAT + address);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain));
  // Open it again with the same key before anyone relies on it.
  const again = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, sealed));
  const same = again.length === plain.length && again.every((v, i) => v === plain[i]);
  plain.fill(0); again.fill(0);
  if (!same) throw new Error('the backup did not open again');
  return JSON.stringify({ format: FORMAT, app: 'Qoin.me', address, kdf: { name: 'argon2id', ...ARGON, dkLen: 32 },
    salt: b64(salt), iv: b64(iv), sealed: b64(sealed), saved: new Date().toISOString() }, null, 1);
}

// Returns { phrase, body, seed } from a backup file's text and its password.
export async function open(text, password) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('that file is not a Qoin.me backup'); }
  if (doc.format !== FORMAT) throw new Error('that file is not a Qoin.me backup');
  const key = await aesKey(password, unb64(doc.salt));
  let plain;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(doc.iv), additionalData: enc.encode(FORMAT + doc.address) }, key, unb64(doc.sealed)));
  } catch { throw new Error('that password does not open this backup'); }
  const inner = JSON.parse(dec.decode(plain)); plain.fill(0);
  const body = unhex(inner.key), phrase = normalizePhrase(inner.phrase);
  if (body.length !== KINDS.key.bytes) throw new Error('the backup is damaged');
  const seed = await unlockSeed(body, phrase);
  if (servicesFor(seed).qoinAddress !== doc.address) { seed.fill(0); throw new Error('the backup is damaged'); }
  return { phrase, body, seed };
}
