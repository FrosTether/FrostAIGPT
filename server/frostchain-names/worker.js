// Frostchain names: one name, taken with a fOTR sound key, that works as name.frostchain, name.qoin.me and
// name.frost.me. This is a first-come registry run by one server. It is not the Frostchain ledger, and it
// says so to anyone who asks. No key that can spend and no sound file is ever sent here: those are opened on the
// person's device. The one secret it keeps is the password of each person's Google Drive backup (see backup.js).
import { renderSVG } from 'uqr';
import { CURVE_KEY_BYTES, SIGNATURE_BYTES, SIGNING_KEY_BYTES, decodeAddress, fotrId, hex, identityHash, statement, validName } from './address.js';
import { backup, backupInfo } from './backup.js';
import { isWowneroAddress } from './wownero.js';

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const CLOCK_SLACK = 10 * MINUTE;
const MAX_BODY = 12_288;
const ALIAS_HOSTS = ['.qoin.me', '.frost.me'];
// Names people would take for the project itself, or that a host needs.
const RESERVED = new Set(('admin administrator api app assets billing chat claude cloudflare dns email frost frostai frostchain frosted ' +
  'frostme frostqore frostwownero frozen frozenai frozenmessenger help info mail mainnet me messenger monero names ns1 ns2 ' +
  'official pay payments qoin qoinme registry root security smtp status support wallet wownero www').split(' '));

class Refusal extends Error {
  constructor(status, error, extra) { super(error); this.status = status; this.body = { error, ...extra }; }
}

const fromBase64 = (text, length) => {
  try {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    if (bytes.length === length) return bytes;
  } catch { /* falls through to the refusal */ }
  throw new Refusal(400, 'bad_request');
};
const toBase64 = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };

async function visitor(request, env) {
  let ip = request.headers.get('cf-connecting-ip') || 'unknown';
  // One home usually holds a whole IPv6 /64, so count it as one visitor.
  if (ip.includes(':')) {
    const [head, tail] = ip.split('::').map((s) => (s ? s.split(':') : []));
    ip = [...head, ...Array(tail ? Math.max(0, 8 - head.length - tail.length) : 0).fill('0'), ...(tail || [])].slice(0, 4).join(':');
  }
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(ip))));
}

// Counts one use in a fixed window, atomically, and refuses once the window is full.
async function limit(env, key, max, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO limits (key, count, expires) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN expires <= ?3 THEN 1 ELSE count + 1 END,
       expires = CASE WHEN expires <= ?3 THEN ?2 ELSE expires END
     RETURNING count, expires`).bind(key, now + windowMs, now).first();
  if (row.count > max) throw new Refusal(429, 'too_many', { retryAfter: Math.ceil((row.expires - now) / 1000) });
}

async function signed(signingKey, message, signature) {
  try {
    const key = await crypto.subtle.importKey('raw-public', signingKey, 'ML-DSA-87', false, ['verify']);
    return await crypto.subtle.verify('ML-DSA-87', key, signature, message);
  } catch { return false; }
}

const publicUrl = (env, name) => `${env.PUBLIC_ORIGIN}/${name}`;
const byName = (env, name) => env.DB.prepare('SELECT * FROM names WHERE name = ?1').bind(name).first();
const byIdentity = (env, id) => env.DB.prepare('SELECT * FROM names WHERE identity_hash = ?1').bind(id).first();

async function bodyOf(request, env) {
  if (typeof env.PEPPER !== 'string' || env.PEPPER.length < 32) throw new Refusal(503, 'not_ready');
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Refusal(413, 'too_large');
  try { return JSON.parse(text) ?? {}; } catch { throw new Refusal(400, 'bad_request'); }
}

async function submit(request, env) {
  const body = await bodyOf(request, env);
  const { action, name, address, time } = body;
  if (!['claim', 'release'].includes(action) || !Number.isSafeInteger(time)) throw new Refusal(400, 'bad_request');
  if (!validName(name)) throw new Refusal(400, 'bad_name');
  if (RESERVED.has(name)) throw new Refusal(403, 'reserved');
  if (Math.abs(Date.now() - time) > CLOCK_SLACK) throw new Refusal(401, 'wrong_clock');
  const halves = await decodeAddress(address);
  if (!halves) throw new Refusal(400, 'bad_address');
  const wownero = body.wownero ?? null; // files from before Wownero addresses were added have none
  if (wownero !== null && !isWowneroAddress(wownero)) throw new Refusal(400, 'bad_address');
  const curveKey = fromBase64(body.curveKey, CURVE_KEY_BYTES);
  const signingKey = fromBase64(body.signingKey, SIGNING_KEY_BYTES);
  const signature = fromBase64(body.signature, SIGNATURE_BYTES);

  await limit(env, 'visitor:' + await visitor(request, env), 20, DAY);
  const id = hex(await identityHash(curveKey, signingKey));
  if (id !== hex(halves.identityHash)) throw new Refusal(400, 'bad_address');
  if (!await signed(signingKey, statement(action, name, address, wownero, time), signature)) throw new Refusal(401, 'bad_signature');

  const mine = await byIdentity(env, id);
  if (mine) {
    if (mine.name !== name) throw new Refusal(409, 'already_named', { name: mine.name });
    // Only a newer statement counts, so an old one can't be replayed to bring a page back.
    const changed = await env.DB.prepare(
      `UPDATE names SET address = ?1, signature = ?2, signed_at = ?3, hidden = ?4, wownero = ?6
       WHERE identity_hash = ?5 AND signed_at < ?3 RETURNING name`)
      .bind(address, toBase64(signature), time, action === 'release' ? 1 : 0, id, wownero).first();
    if (!changed) throw new Refusal(409, 'stale');
  } else {
    if (action === 'release') throw new Refusal(404, 'not_found');
    if (await byName(env, name)) throw new Refusal(409, 'taken');
    await limit(env, 'new-names', Number(env.MAX_NAMES_PER_DAY) || 0, DAY);
    await env.DB.prepare('DELETE FROM limits WHERE expires <= ?1').bind(Date.now()).run();
    const added = await env.DB.prepare(
      `INSERT INTO names (name, identity_hash, address, curve_key, signing_key, signature, signed_at, claimed, wownero)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT DO NOTHING RETURNING name`)
      .bind(name, id, address, toBase64(curveKey), toBase64(signingKey), toBase64(signature), time, Date.now(), wownero).first();
    if (!added) throw new Refusal(409, 'taken'); // someone else got there between the check and now
  }
  return { status: mine ? 200 : 201, body: { name, address, wownero, url: publicUrl(env, name), hidden: action === 'release' } };
}

async function lookup(env, name) {
  if (!validName(name)) throw new Refusal(400, 'bad_name');
  if (RESERVED.has(name)) throw new Refusal(403, 'reserved');
  const row = await byName(env, name);
  if (!row) throw new Refusal(404, 'not_found');
  if (row.hidden) throw new Refusal(410, 'released');
  const { lock, identityHash: id } = await decodeAddress(row.address);
  return { status: 200, body: {
    name, aliases: [name + '.frostchain', name + '.qoin.me', name + '.frost.me'], aliasesLive: false, url: publicUrl(env, name),
    address: row.address, wownero: row.wownero, qoinLock: hex(lock), fotrId: fotrId(id), claimed: row.claimed,
    onChain: false, // held by this server, not by the Frostchain ledger
    proof: { action: 'claim', time: row.signed_at, curveKey: row.curve_key, signingKey: row.signing_key, signature: row.signature },
  } };
}

// Every value put in these pages is a checked name, address or number, but escape anyway.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const shell = (title, main, script = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<meta property="og:title" content="${esc(title)}"><link rel="stylesheet" href="/_/style.css"></head>
<body><header><a class="brand" href="/">Frostchain names</a></header><main>${main}</main>${script}</body></html>`;

const payBlock = (coin, id, address, hint) => `<h2>${coin} address</h2><div class="pay"><div class="qr" role="img" aria-label="QR code of the ${coin} address">${
  renderSVG(address, { border: 2, whiteColor: '#fff', blackColor: '#10202b' })}</div>
<div><code id="${id}">${esc(address)}</code><button data-copy="${id}">Copy ${coin} address</button>
<p class="hint">${hint}</p></div></div>`;

function namePage(env, person, amount) {
  const { name, address, wownero, qoinLock, fotrId: id } = person;
  return shell(`${name}.frostchain`, `
<p class="lead">${amount ? 'Asked for' : wownero ? 'Send Wownero or Qoin to' : 'Send Qoin to'}</p>
<h1>${amount ? `${esc(amount)} QOIN to ` : ''}${esc(name)}<span class="tld">.frostchain</span></h1>
<p class="also">${esc(name)}.qoin.me and ${esc(name)}.frost.me will lead here too, but those web addresses aren’t connected yet.</p>
${wownero && !amount ? payBlock('Wownero', 'wownero', wownero, 'A standard Wownero address. Payments to it are real and can’t be undone, so send a small amount first.') : ''}
${payBlock('Qoin', 'address', address, 'Qoin’s main network isn’t open yet, so use this for test Qoin only. Wownero and Monero wallets refuse this address.')}
<h2>Message ${esc(name)}</h2><p>In Frozen Messenger, check that their fOTR ID is exactly this before you trust a chat:</p>
<code id="fotr">${esc(id)}</code>
<details><summary>For Qoin wallets that ask for a 64-character lock</summary><code id="lock">${esc(qoinLock)}</code><button data-copy="lock">Copy lock</button></details>
<p class="hint">Whoever holds this name signed for it with their sound key (<a href="/api/names/${esc(name)}">see the proof</a>).
The name is kept by this site, not yet by the Frostchain ledger, and it says nothing about who they are in real life.</p>`,
  '<script type="module" src="/_/copy.js"></script>');
}

const missingPage = (env, name, error) => {
  const free = error === 'not_found';
  return shell(`${name}.frostchain`, `<h1>${esc(name)}<span class="tld">.frostchain</span></h1>
<p>${free ? 'Nobody has this name yet.' : error === 'released' ? 'The owner took this page down.' : 'This name can’t be used.'}</p>
<p><a class="button" href="${esc(env.PUBLIC_ORIGIN)}/${free ? '#' + esc(name) : ''}">${free ? 'Take this name' : 'Make your own name'}</a></p>`);
};

const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://www.googleapis.com; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'strict-transport-security': 'max-age=31536000',
};
const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };

/** `files` holds the site's own page, scripts and styles, which build.mjs packs into the worker. */
export const site = (files) => ({
  async fetch(request, env) {
    const url = new URL(request.url);
    const send = (body, status, type, extra) => new Response(request.method === 'HEAD' ? null : body,
      { status, headers: { ...HEADERS, 'content-type': type, 'cache-control': 'no-store', ...extra } });
    const json = ({ status, body }) => send(JSON.stringify(body), status, 'application/json', { 'access-control-allow-origin': '*' });
    const html = (body, status = 200) => send(body, status, 'text/html; charset=utf-8');
    const isApi = url.pathname.startsWith('/api/');
    try {
      if (url.pathname === '/api/names' && request.method === 'POST') return json(await submit(request, env));
      const step = /^\/api\/backup\/([a-z]+)$/.exec(url.pathname);
      if (step && request.method === 'POST') {
        // Other sites' pages can't read this one, unlike the public names.
        const { status, body } = await backup(step[1], await bodyOf(request, env), request, env, { Refusal, limit, visitor });
        return send(JSON.stringify(body), status, 'application/json');
      }
      if (!['GET', 'HEAD'].includes(request.method)) throw new Refusal(405, 'method_not_allowed');
      if (url.pathname === '/api/backup') return json(backupInfo(env));
      if (url.pathname === '/_/google') return html(shell('Signed in', '<h1>Go back to the page you came from</h1><p>You can close this one.</p>', '<script type="module" src="/_/google.js"></script>'));
      if (isApi) {
        const m = /^\/api\/names\/([^/]+)$/.exec(url.pathname);
        if (!m) throw new Refusal(404, 'no_such_route');
        return json(await lookup(env, m[1]));
      }
      const file = /^\/_\/([a-z]+\.(js|css))$/.exec(url.pathname);
      if (file) return Object.hasOwn(files, file[1]) ? send(files[file[1]], 200, TYPES[file[2]], { 'cache-control': 'max-age=300' }) : html(shell('Not found', '<h1>Not found</h1>'), 404);

      // name.qoin.me/25 and me.example/name/25 are the same page.
      const zone = ALIAS_HOSTS.find((h) => url.hostname.endsWith(h));
      const label = zone ? url.hostname.slice(0, -zone.length) : '';
      const path = url.pathname.split('/').filter(Boolean);
      if (label && label !== 'www') path.unshift(label);
      if (path.length === 0) return html(files['index.html']);
      const name = path[0].toLowerCase().replace(/\.(frostchain|qoin\.me|frost\.me)$/, '');
      const amount = path[1];
      if (!validName(name) || path.length > 2 || (amount && !/^(0|[1-9]\d{0,7})(\.\d{1,8})?$/.test(amount))) {
        return html(shell('Not found', '<h1>Not found</h1><p><a href="/">Make a name</a></p>'), 404);
      }
      try { return html(namePage(env, (await lookup(env, name)).body, amount)); }
      catch (e) { if (e instanceof Refusal) return html(missingPage(env, name, e.message), e.status); throw e; }
    } catch (e) {
      if (e instanceof Refusal) return json(e);
      console.error('Names error:', e.message);
      return isApi ? json({ status: 500, body: { error: 'server_error' } }) : html(shell('Something went wrong', '<h1>Something went wrong</h1><p>Try again in a minute.</p>'), 500);
    }
  },
});
