// Shared by this folder's tests and tools/relay.
import { hkdfSync, scryptSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions } from 'miniflare';

const files = ['worker.js', 'inbox.js', 'room.js', 'common.js'];
/** The relay as Miniflare runs it, with room for small changes. */
export const options = (bindings = {}, limits = {}, more = {}) => convertV4MiniflareOptions({
  ...more,
  rootPath: fileURLToPath(new URL('.', import.meta.url)),
  modules: files.map((path) => ({ type: 'ESModule', path })),
  compatibilityDate: '2026-12-01',
  bindings,
  durableObjects: { INBOX: { className: 'Inbox', useSQLite: true }, ROOM: { className: 'Room', useSQLite: true } },
  ratelimits: {
    REQUESTS: { namespace_id: '1', simple: { limit: limits.requests ?? 100000, period: 60 } },
    NEW_ROOMS: { namespace_id: '2', simple: { limit: limits.rooms ?? 1000, period: 60 } },
  },
});

// What the app does with a room code and PIN (PROTOCOL.md, "Room codes").
export function roomKeys(code, pin) {
  const derive = (key, label) => Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'frosted-room-v1 ' + label, 32));
  const stretched = scryptSync(pin, code, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { id: derive(code, 'id').subarray(0, 16).toString('hex'), proof: derive(stretched, 'proof').toString('hex') };
}
