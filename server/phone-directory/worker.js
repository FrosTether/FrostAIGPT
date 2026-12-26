// Frosted phone directory: proves someone holds a phone number by texting it a code, then lets other
// registered people look that number up and get its chat (XMPP) address.
// It holds no messages, keys, passwords or readable phone numbers.
import { senders } from './senders.js';

const APP_ORIGIN = 'https://appassets.androidplatform.net';
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const CODE_LIFETIME = 10 * MINUTE;
const RESEND_AFTER = MINUTE;
const MAX_ATTEMPTS = 5;
const MAX_BODY = 2048;
const ADDRESS = /^[a-z0-9._+=-]{1,128}@[a-z0-9.-]{1,190}$/;
// Caribbean and premium area codes share +1 but bill as international or premium texts.
const NANP_EXCLUDED = new Set(['242', '246', '264', '268', '284', '345', '441', '473', '649', '658', '664', '721',
  '758', '767', '784', '809', '829', '849', '868', '869', '876', '900']);

class Refusal extends Error {
  constructor(status, error, extra) { super(error); this.status = status; this.body = { error, ...extra }; }
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function mac(env, label, value) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(env.PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(label + '\0' + value))));
}

function randomCode() {
  // Rejection sampling keeps all million codes equally likely.
  const n = new Uint32Array(1);
  do crypto.getRandomValues(n); while (n[0] >= 4_294_000_000);
  return String(n[0] % 1_000_000).padStart(6, '0');
}

const prefixes = (env) => (env.ALLOWED_PREFIXES || '').split(',').map((s) => s.trim()).filter((s) => /^\+[1-9]\d{0,6}$/.test(s));
const senderFor = (env) => (Object.hasOwn(senders, env.SMS_PROVIDER || '') ? senders[env.SMS_PROVIDER] : null);
const configured = (env) => typeof env.PEPPER === 'string' && env.PEPPER.length >= 32;
const canSend = (env) => configured(env) && prefixes(env).length > 0 && !!senderFor(env)?.ready(env);

function numberFrom(body) {
  if (typeof body.number !== 'string' || !/^\+[1-9]\d{7,14}$/.test(body.number)) throw new Refusal(400, 'bad_number');
  return body.number;
}

function assertCanText(env, number) {
  const prefix = prefixes(env).find((p) => number.startsWith(p));
  if (!prefix) throw new Refusal(403, 'country_not_supported');
  if (number.startsWith('+1')) {
    if (!/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(number)) throw new Refusal(400, 'bad_number');
    if (prefix === '+1' && NANP_EXCLUDED.has(number.slice(2, 5))) throw new Refusal(403, 'country_not_supported');
  }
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

// One home usually holds a whole IPv6 /64, so count it as one visitor.
function visitor(request) {
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array(gap).fill('0'), ...right].slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Refusal(413, 'too_large');
  let body;
  try { body = JSON.parse(text); } catch { throw new Refusal(400, 'bad_request'); }
  if (!body || typeof body !== 'object') throw new Refusal(400, 'bad_request');
  return body;
}

async function authenticate(request, env) {
  const m = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization') || '');
  const row = m && await env.DB.prepare('SELECT number_hash FROM registrations WHERE token_hash = ?1')
    .bind(await mac(env, 'token', m[1])).first();
  if (!row) throw new Refusal(401, 'not_registered');
  return row.number_hash;
}

async function start(request, env) {
  if (!canSend(env)) throw new Refusal(503, 'not_ready');
  const body = await readBody(request);
  const number = numberFrom(body);
  assertCanText(env, number);
  const address = String(body.address || '').toLowerCase();
  if (!ADDRESS.test(address)) throw new Refusal(400, 'bad_address');

  const numberHash = await mac(env, 'number', number);
  await limit(env, 'start-ip:' + await mac(env, 'ip', visitor(request)), 10, DAY);
  await limit(env, 'resend:' + numberHash, 1, RESEND_AFTER);
  await limit(env, 'start-number:' + numberHash, 5, DAY);
  await limit(env, 'texts', Number(env.MAX_TEXTS_PER_DAY) || 0, DAY);

  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM pending WHERE expires <= ?1').bind(now),
    env.DB.prepare('DELETE FROM limits WHERE expires <= ?1').bind(now),
  ]);

  const sender = senderFor(env);
  const session = randomHex(16);
  const code = sender.makesOwnCodes ? null : randomCode();
  await env.DB.prepare('INSERT INTO pending (session, number_hash, address, code_hash, expires) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(session, numberHash, address, code && await mac(env, 'code', session + code), now + CODE_LIFETIME).run();
  try {
    await sender.send(env, number, code);
  } catch (e) {
    await env.DB.prepare('DELETE FROM pending WHERE session = ?1').bind(session).run();
    // Only the sender's own short message: never the number or the code.
    console.error('Text not sent:', e.message);
    throw new Refusal(502, 'text_not_sent');
  }
  return { status: 200, body: { session, expiresIn: CODE_LIFETIME / 1000, resendAfter: RESEND_AFTER / 1000 } };
}

async function verify(request, env) {
  const body = await readBody(request);
  const number = numberFrom(body);
  if (!/^[0-9a-f]{32}$/.test(body.session || '') || !/^\d{6}$/.test(body.code || '')) throw new Refusal(400, 'bad_request');

  // Spend the attempt before checking it, so parallel guesses can't share one.
  const row = await env.DB.prepare(
    `UPDATE pending SET attempts = attempts + 1
     WHERE session = ?1 AND number_hash = ?2 AND attempts < ?3 AND expires > ?4 RETURNING *`)
    .bind(body.session, await mac(env, 'number', number), MAX_ATTEMPTS, Date.now()).first();
  if (!row) throw new Refusal(410, 'code_expired');

  let right;
  if (row.code_hash) {
    right = await mac(env, 'code', row.session + body.code) === row.code_hash;
  } else {
    try { right = !!await senderFor(env)?.check(env, number, body.code); }
    catch (e) { console.error('Code check failed:', e.message); throw new Refusal(502, 'check_failed'); }
  }
  if (!right) throw new Refusal(403, 'wrong_code', { attemptsLeft: MAX_ATTEMPTS - row.attempts });

  // A code works once, even if the same request arrives twice.
  const used = await env.DB.prepare('DELETE FROM pending WHERE session = ?1 RETURNING session').bind(row.session).first();
  if (!used) throw new Refusal(410, 'code_expired');

  const token = randomHex(32);
  // Whoever holds the number now replaces any earlier owner, whose token stops working.
  await env.DB.prepare(
    `INSERT INTO registrations (number_hash, address, token_hash, created) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(number_hash) DO UPDATE SET address = excluded.address, token_hash = excluded.token_hash, created = excluded.created`)
    .bind(row.number_hash, row.address, await mac(env, 'token', token), Date.now()).run();
  return { status: 200, body: { token, address: row.address } };
}

async function lookup(request, env) {
  const me = await authenticate(request, env);
  const number = numberFrom(await readBody(request));
  await limit(env, 'lookup:' + me, 100, DAY);
  const row = await env.DB.prepare('SELECT address FROM registrations WHERE number_hash = ?1')
    .bind(await mac(env, 'number', number)).first();
  if (!row) throw new Refusal(404, 'not_found');
  return { status: 200, body: { address: row.address } };
}

async function remove(request, env) {
  const me = await authenticate(request, env);
  await env.DB.prepare('DELETE FROM registrations WHERE number_hash = ?1').bind(me).run();
  return { status: 204 };
}

const routes = {
  'GET /v1/status': async (_, env) => ({ status: 200, body: { ready: canSend(env), prefixes: prefixes(env) } }),
  'POST /v1/start': start,
  'POST /v1/verify': verify,
  'POST /v1/lookup': lookup,
  'DELETE /v1/registration': remove,
};

export default {
  async fetch(request, env) {
    const headers = {
      'access-control-allow-origin': APP_ORIGIN,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST, DELETE',
      'access-control-max-age': '86400',
      'cache-control': 'no-store',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const reply = ({ status, body }) => new Response(body ? JSON.stringify(body) : null,
      { status, headers: body ? { ...headers, 'content-type': 'application/json' } : headers });
    const path = new URL(request.url).pathname;
    try {
      const route = routes[request.method + ' ' + path];
      if (!route) throw new Refusal(404, 'no_such_route');
      if (path !== '/v1/status' && !configured(env)) throw new Refusal(503, 'not_ready');
      return reply(await route(request, env));
    } catch (e) {
      if (e instanceof Refusal) return reply(e);
      console.error('Directory error:', e.message);
      return reply({ status: 500, body: { error: 'server_error' } });
    }
  },
};
