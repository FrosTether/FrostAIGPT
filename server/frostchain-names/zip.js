// A zip whose files are locked with AES-256, in the common WinZip format (AE-2), so 7-Zip and others can open it too.
// Nothing is compressed: Opus sound doesn't get smaller.
import { ecb } from '@noble/ciphers/aes.js';
import { concat } from './address.js';

const enc = new TextEncoder(), TAG = 10, ROUNDS = 1000; // the format fixes these
const DAMAGED = 'This backup is damaged, or its password doesn’t fit.';
const numbers = (...pairs) => concat(...pairs.map(([value, size]) => Uint8Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** i) & 255)));

async function keysOf(password, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-1', salt, iterations: ROUNDS }, base, 66 * 8));
  const mac = await crypto.subtle.importKey('raw', bits.slice(32, 64), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  return { key: bits.slice(0, 32), check: bits.slice(64), tag: async (data) => new Uint8Array(await crypto.subtle.sign('HMAC', mac, data)).slice(0, TAG) };
}

// The format counts blocks from 1 with the low byte first. The browser's own counter mode puts the high byte first.
function mask(data, key) {
  const blocks = new Uint8Array(Math.ceil(data.length / 16) * 16), view = new DataView(blocks.buffer);
  for (let at = 0; at < blocks.length; at += 16) view.setUint32(at, at / 16 + 1, true);
  const stream = ecb(key, { disablePadding: true }).encrypt(blocks);
  return data.map((byte, i) => byte ^ stream[i]);
}

/** `files` is a list of { name, bytes }. */
export async function pack(files, password) {
  const parts = [], index = [];
  let at = 0;
  for (const { name, bytes } of files) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), { key, check, tag } = await keysOf(password, salt), hidden = mask(bytes, key);
    const body = concat(salt, check, hidden, await tag(hidden)), label = enc.encode(name);
    const extra = numbers([0x9901, 2], [7, 2], [2, 2], [0x4541, 2], [3, 1], [0, 2]);
    // Version 5.1, locked with a UTF-8 name, method 99 (AES), no date, and no checksum of the contents.
    const about = concat(numbers([51, 2], [0x801, 2], [99, 2], [0, 2], [0x21, 2], [0, 4], [body.length, 4], [bytes.length, 4], [label.length, 2], [extra.length, 2]));
    const local = concat(numbers([0x04034b50, 4]), about, label, extra, body);
    index.push(concat(numbers([0x02014b50, 4], [51, 2]), about, numbers([0, 2], [0, 2], [0, 2], [0, 4], [at, 4]), label, extra));
    parts.push(local); at += local.length;
  }
  const list = concat(...index);
  return concat(...parts, list, numbers([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [list.length, 4], [at, 4], [0, 2]));
}

/** Reads a zip that `pack` made. */
export async function unpack(zip, password) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength), files = [];
  try {
    for (let at = 0; view.getUint32(at, true) === 0x04034b50;) {
      const size = view.getUint32(at + 18, true), from = at + 30 + view.getUint16(at + 26, true);
      const name = new TextDecoder().decode(zip.slice(at + 30, from)), start = from + view.getUint16(at + 28, true);
      const body = zip.slice(start, at = start + size), hidden = body.slice(18, -TAG);
      const { key, check, tag } = await keysOf(password, body.slice(0, 16)), seal = concat(check, await tag(hidden));
      if (body.length !== size || seal.some((b, i) => b !== concat(body.slice(16, 18), body.slice(-TAG))[i])) throw new Error(DAMAGED);
      files.push({ name, bytes: mask(hidden, key) });
    }
  } catch { throw new Error(DAMAGED); }
  if (!files.length) throw new Error(DAMAGED);
  return files;
}
