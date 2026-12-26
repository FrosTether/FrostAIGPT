// The encrypted backup that this site keeps. It is a zip of two parts: the wallet file's contents, and the spend
// file's tape, which is still locked with its own passkey secret. The zip gets a new random password every time, sealed
// with the wallet file's key. So the passkey opens the backup, and this site never can (see ../backup.js).
import { pack, unpack } from '../zip.js';
import { person, tapeOf } from '../soundkey.js';

const enc = new TextEncoder();
const toBase64 = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const REASONS = { no_backup: 'There’s no backup for that passkey.', too_many: 'Too many backups from here today. Try again tomorrow.' };

async function ask(action, id, more) {
  let reply;
  try { reply = await fetch('/api/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, id, ...more }) }); }
  catch { throw new Error('Can’t reach the site. Check your connection.'); }
  const answer = await reply.json().catch(() => ({}));
  if (!reply.ok) throw Object.assign(new Error(REASONS[answer.error] || 'The backup didn’t work. Try again in a minute.'), { none: answer.error === 'no_backup' });
  return answer;
}

/** `key` is the wallet file's passkey secret: 256 random bits, so nobody can guess it from what the site stores. */
async function partsOf(key) {
  const base = await crypto.subtle.importKey('raw', enc.encode(key), 'HKDF', false, ['deriveBits']);
  const bits = async (info) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('FROSTCHAIN_BACKUP_V1'), info: enc.encode(info) }, base, 256));
  const id = toBase64(await bits('id')).replace(/\+/g, '-').replace(/\//g, '_').replace('=', '');
  return { id, seal: await crypto.subtle.importKey('raw', await bits('seal'), 'AES-GCM', false, ['encrypt', 'decrypt']) };
}

async function read({ id, seal }) {
  const { zip, lock } = await ask('open', id), sealed = fromBase64(lock);
  let password;
  try { password = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.slice(0, 12) }, seal, sealed.slice(12))); }
  catch { throw new Error('This backup is damaged.'); }
  const [wallet, spend] = await unpack(fromBase64(zip), password);
  return { data: JSON.parse(new TextDecoder().decode(wallet.bytes)), tape: spend.bytes };
}

export const openBackup = async (key) => {
  const { data, tape } = await read(await partsOf(key));
  return { me: await person(data), tape };
};
export const deleteBackup = async (key) => ask('delete', (await partsOf(key)).id);

/** Without `spendSamples` the spend file in the backup so far stays. Returns only after reading the new backup back. */
export async function backUp(key, me, spendSamples) {
  const parts = await partsOf(key);
  let tape;
  if (spendSamples) tape = tapeOf(spendSamples);
  else {
    const before = await read(parts).catch((e) => { throw e.none ? new Error('Open your spend file at the bottom of this page first, so the backup has both files.') : e; });
    if (before.data.frostchain?.address !== me.address) throw new Error('The backup is for different addresses. Open your spend file at the bottom of this page first.');
    tape = before.tape;
  }
  const password = toBase64(crypto.getRandomValues(new Uint8Array(32))), iv = crypto.getRandomValues(new Uint8Array(12));
  const zip = await pack([{ name: 'wallet.json', bytes: enc.encode(JSON.stringify(me.data)) }, { name: 'spend.tape', bytes: tape }], password);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, parts.seal, enc.encode(password)));
  await ask('save', parts.id, { zip: toBase64(zip), lock: toBase64([...iv, ...sealed]) });
  const back = await read(parts);
  if (JSON.stringify(back.data) !== JSON.stringify(me.data) || back.tape.some((b, i) => b !== tape[i])) throw new Error('The backup came back different, so it doesn’t count. Try again.');
}
