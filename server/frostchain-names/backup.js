// People's backups. The page makes them (site/backup.js) and this server only keeps them: one small encrypted zip per
// passkey, with its password sealed by that passkey. Nothing here can open either. `id` is a secret that only the
// passkey can make, so whoever sends it may read and replace the backup. Only its hash is stored.
import { hex } from './address.js';

const DAY = 86_400_000;
export const MOST_BACKUP = 160_000;

/** `tools` has the worker's Refusal, limit and visitor. */
export async function backup(body, request, env, { Refusal, limit, visitor }) {
  const { action, id, zip, lock } = body;
  if (!['save', 'open', 'delete'].includes(action) || typeof id !== 'string' || !/^[\w-]{43}$/.test(id)) throw new Refusal(400, 'bad_request');
  await limit(env, 'backup:' + await visitor(request, env), 200, DAY);
  const owner = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))));
  const kept = await env.DB.prepare('SELECT zip, lock, made FROM backups WHERE owner = ?1').bind(owner).first();
  if (action === 'save') {
    if (![zip, lock].every((part) => typeof part === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(part)) || lock.length > 200) throw new Refusal(400, 'bad_request');
    if (!kept) await limit(env, 'new-backups', Number(env.MAX_NAMES_PER_DAY) || 0, DAY);
    // Both parts change together, so the old zip and its password are gone at once.
    await env.DB.prepare(`INSERT INTO backups (owner, zip, lock, made) VALUES (?1, ?2, ?3, ?4)
      ON CONFLICT(owner) DO UPDATE SET zip = ?2, lock = ?3, made = ?4`).bind(owner, zip, lock, Date.now()).run();
    return { status: 200, body: {} };
  }
  if (!kept) throw new Refusal(404, 'no_backup');
  if (action === 'open') return { status: 200, body: kept };
  await env.DB.prepare('DELETE FROM backups WHERE owner = ?1').bind(owner).run();
  return { status: 200, body: {} };
}
