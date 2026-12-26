// The encrypted zip in the person's own Google Drive. See ../backup.js for who holds what.
// The page may only see Drive files that it made itself.
import { pack, unpack } from '../zip.js';

const FILES = 'https://www.googleapis.com/drive/v3/files', UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const REASONS = {
  too_many: 'Too many backups from this account today. Try again tomorrow.', google_refused: 'Google didn’t accept the sign-in. Try again.',
  no_drive: 'Google didn’t give this page a place in your Drive. Sign in again and leave the Drive box ticked.',
  signed_out: 'The Google sign-in ran out. Try again.', no_key: 'This backup’s password was replaced by a newer backup, so it can’t be opened.',
};
const url64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const random = () => url64(crypto.getRandomValues(new Uint8Array(32)));
let clientId = null, google = null, stop = null;

/** Whether this site has Google sign-in set up. */
export async function driveReady() {
  try { clientId = (await (await fetch('/api/backup')).json()).clientId; } catch { clientId = null; }
  return !!clientId;
}
export const stopWaiting = () => stop?.();

async function server(action, body) {
  let reply;
  try { reply = await fetch('/api/backup/' + action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: google?.session, ...body }) }); }
  catch { throw new Error('Can’t reach the site. Check your connection.'); }
  const answer = await reply.json().catch(() => ({}));
  if (answer.error === 'signed_out') google = null;
  if (!reply.ok) throw new Error(REASONS[answer.error] || 'The backup didn’t work. Try again in a minute.');
  return answer;
}

/** Call this first after a tap, or the browser blocks the sign-in window. */
export async function signIn() {
  if (google && google.until > Date.now()) return;
  const verifier = random(), state = random();
  const challenge = url64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const heard = new BroadcastChannel('google');
  try {
    const code = await new Promise((resolve, reject) => {
      stop = () => reject(new Error('Stopped.'));
      heard.onmessage = ({ data }) => {
        if (data.state !== state) return;
        if (data.code) resolve(data.code); else reject(new Error('The Google sign-in was closed or refused.'));
      };
      const opened = window.open('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: clientId, redirect_uri: location.origin + '/_/google', response_type: 'code', scope: 'openid https://www.googleapis.com/auth/drive.file',
        state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' }));
      if (!opened) reject(new Error('Your browser blocked the Google window. Allow pop-ups for this page and try again.'));
    });
    const { access, session, lasts } = await server('session', { code, verifier });
    google = { access, session, until: Date.now() + lasts - 60_000 };
  } finally { stop = null; heard.close(); }
}

async function drive(url, options = {}) {
  let reply;
  try { reply = await fetch(url, { ...options, headers: { ...options.headers, authorization: 'Bearer ' + google.access } }); }
  catch { throw new Error('Can’t reach Google Drive. Check your connection.'); }
  if (reply.ok) return reply;
  if (reply.status === 401) google = null;
  const why = (await reply.json().catch(() => ({}))).error?.errors?.[0]?.reason;
  throw new Error(why === 'storageQuotaExceeded' ? 'Your Google Drive is full.' : why === 'accessNotConfigured' ? 'This site’s Google Drive access isn’t turned on yet.' : 'Google Drive refused. Try again in a minute.');
}
const read = async (id) => new Uint8Array(await (await drive(`${FILES}/${id}?alt=media`)).arrayBuffer());

/** The backups in this Drive, newest first. `appProperties` has the wallet's fOTR ID and which password it needs. */
export async function backups() {
  const query = new URLSearchParams({ q: "appProperties has { key='frostchain' and value='1' } and trashed=false", orderBy: 'createdTime desc', pageSize: '100', fields: 'files(id,name,createdTime,appProperties)' });
  return (await (await drive(`${FILES}?${query}`)).json()).files;
}

/** `filesFor` gets the new password and returns [{ name, bytes }]. The older backup goes only once the new one has been read back. */
export async function backUp(name, wallet, filesFor) {
  const older = (await backups()).filter((file) => file.appProperties.wallet === wallet);
  const { id, key } = await server('new');
  const files = await filesFor(key), zip = await pack(files, key);
  const about = { name: name + '.frostchain.zip', mimeType: 'application/zip', appProperties: { frostchain: '1', wallet, key: id },
    description: `Encrypted backup of ${name}.frostchain. Open it at ${location.origin}. Its password changes with every backup.` };
  const edge = 'frostchain' + random();
  const made = await (await drive(UPLOAD + '?uploadType=multipart&fields=id', { method: 'POST', headers: { 'content-type': 'multipart/related; boundary=' + edge },
    body: new Blob([`--${edge}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(about)}\r\n--${edge}\r\ncontent-type: application/zip\r\n\r\n`, zip, `\r\n--${edge}--`]) })).json();
  const back = await unpack(await read(made.id), key);
  if (back.length !== files.length || back.some((f, i) => f.name !== files[i].name || f.bytes.length !== files[i].bytes.length || f.bytes.some((b, at) => b !== files[i].bytes[at]))) throw new Error('Google Drive gave back something different, so this backup doesn’t count. Try again.');
  if (older.length) await server('forget', { ids: older.map((file) => file.appProperties.key) });
  for (const file of older) await drive(`${FILES}/${file.id}`, { method: 'DELETE' }).catch(() => {}); // it can't be opened any more either way
}

/** Opens one of `backups()` and returns its files and the password they came with. */
export async function openBackup(file) {
  const { key } = await server('open', { id: file.appProperties.key });
  return { key, files: await unpack(await read(file.id), key) };
}
