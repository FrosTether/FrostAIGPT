// The passwords of people's Google Drive backups. The zip itself goes from the person's browser to their own Drive
// and never comes here. This server keeps only its password, sealed, and gives it out after a Google sign-in to the
// same account. Every backup gets a new password and the old one is deleted, so older copies of the zip stay shut.
// The spend file inside has its own lock, the person's passkey, which neither Google nor this server has.
import { hex } from './address.js';

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE, SESSION = 30 * MINUTE, MOST_KEYS = 200;
const enc = new TextEncoder();
const text64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const bytes64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const ready = (env) => !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET && (env.BACKUP_SECRET?.length ?? 0) >= 32;
const secret = async (env, use) => crypto.subtle.importKey('raw',
  await crypto.subtle.digest('SHA-256', enc.encode(`FROSTCHAIN_BACKUP_V1|${use}|${env.BACKUP_SECRET}`)),
  use === 'seal' ? 'AES-GCM' : { name: 'HMAC', hash: 'SHA-256' }, false, use === 'seal' ? ['encrypt', 'decrypt'] : ['sign', 'verify']);

/** `tools` has the worker's Refusal, limit and visitor. */
export async function backup(action, body, request, env, { Refusal, limit, visitor }) {
  if (!ready(env)) throw new Refusal(503, 'not_ready');
  const bad = () => new Refusal(400, 'bad_request');

  if (action === 'session') {
    const { code, verifier } = body;
    if (typeof code !== 'string' || typeof verifier !== 'string' || code.length > 2048 || !/^[\w-]{43}$/.test(verifier)) throw bad();
    await limit(env, 'google:' + await visitor(request, env), 60, DAY);
    const reply = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, code, code_verifier: verifier,
      grant_type: 'authorization_code', redirect_uri: env.PUBLIC_ORIGIN + '/_/google' }) });
    const got = await reply.json().catch(() => ({}));
    if (!reply.ok) { console.error('Google sign-in refused:', reply.status, String(got.error)); throw new Refusal(401, 'google_refused'); }
    // The ID token came straight from Google over HTTPS, which its rules accept in place of checking the signature.
    let who;
    try { who = JSON.parse(new TextDecoder().decode(bytes64(got.id_token.split('.')[1]))); } catch { throw new Refusal(401, 'google_refused'); }
    if (who.aud !== env.GOOGLE_CLIENT_ID || !['https://accounts.google.com', 'accounts.google.com'].includes(who.iss) || !who.sub) throw new Refusal(401, 'google_refused');
    if (!String(got.scope).split(' ').includes('https://www.googleapis.com/auth/drive.file')) throw new Refusal(403, 'no_drive');
    const mac = await secret(env, 'session');
    const owner = hex(new Uint8Array(await crypto.subtle.sign('HMAC', await secret(env, 'owner'), enc.encode(who.sub))));
    const claim = text64(enc.encode(JSON.stringify({ owner, until: Date.now() + SESSION })));
    return { status: 200, body: { access: got.access_token, session: claim + '.' + text64(new Uint8Array(await crypto.subtle.sign('HMAC', mac, enc.encode(claim)))), lasts: SESSION } };
  }

  let owner;
  try {
    const [claim, mark] = body.session.split('.');
    if (!await crypto.subtle.verify('HMAC', await secret(env, 'session'), bytes64(mark), enc.encode(claim))) throw 0;
    const said = JSON.parse(new TextDecoder().decode(bytes64(claim)));
    if (said.until > Date.now()) owner = said.owner;
  } catch { /* refused below */ }
  if (!owner) throw new Refusal(401, 'signed_out');
  const seal = await secret(env, 'seal'), bound = (id) => enc.encode(owner + '|' + id);

  if (action === 'new') {
    await limit(env, 'backup:' + owner, 60, DAY);
    const { n } = await env.DB.prepare('SELECT COUNT(*) n FROM backups WHERE owner = ?1').bind(owner).first();
    if (n >= MOST_KEYS) throw new Refusal(429, 'too_many');
    const id = hex(crypto.getRandomValues(new Uint8Array(16))), iv = crypto.getRandomValues(new Uint8Array(12)), key = text64(crypto.getRandomValues(new Uint8Array(32)));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bound(id) }, seal, enc.encode(key)));
    await env.DB.prepare('INSERT INTO backups (id, owner, sealed, made) VALUES (?1, ?2, ?3, ?4)').bind(id, owner, text64(iv) + '.' + text64(sealed), Date.now()).run();
    return { status: 201, body: { id, key } };
  }
  if (action === 'open') {
    await limit(env, 'open:' + owner, 60, DAY);
    const row = await env.DB.prepare('SELECT sealed FROM backups WHERE id = ?1 AND owner = ?2').bind(String(body.id), owner).first();
    if (!row) throw new Refusal(404, 'no_key');
    const [iv, sealed] = row.sealed.split('.').map(bytes64);
    const key = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: bound(body.id) }, seal, sealed));
    return { status: 200, body: { key } };
  }
  if (action === 'forget') { // the page asks for this only after it has read the newer backup back
    if (!Array.isArray(body.ids) || body.ids.length > MOST_KEYS || body.ids.some((id) => typeof id !== 'string')) throw bad();
    for (const id of body.ids) await env.DB.prepare('DELETE FROM backups WHERE id = ?1 AND owner = ?2').bind(id, owner).run();
    return { status: 200, body: {} };
  }
  throw new Refusal(404, 'no_such_route');
}

export const backupInfo = (env) => ({ status: 200, body: { clientId: ready(env) ? env.GOOGLE_CLIENT_ID : null } });
