// Frosted relay: carries sealed messages between phones, one to one and in PIN rooms. There are no accounts.
// A phone is known by the key it signs with. The relay can't read messages, profiles, room names or PINs.
// PROTOCOL.md describes every request.
import {
  CLOCK_SLACK, DEVICE, HASH, MAX_CARD, MAX_JSON, MAX_PAYLOAD, MAX_PROFILE, MAX_TTL, MESSAGE_ID, ROOM, SECRET, sha256, signer,
} from './common.js';

export { Inbox } from './inbox.js';
export { Room } from './room.js';

const APP_ORIGIN = 'https://appassets.androidplatform.net';

class Refusal extends Error {
  constructor(status, error, extra) { super(error); this.status = status; this.body = { error, ...extra }; }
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

async function limit(binding, key) {
  if (!(await binding.limit({ key })).success) throw new Refusal(429, 'too_many', { retryAfter: 60 });
}

async function read(request, max) {
  if (Number(request.headers.get('content-length')) > max) throw new Refusal(413, 'too_large');
  if (!request.body) return new ArrayBuffer(0);
  // A length can be missing or wrong, so stop as soon as too much has arrived.
  const parts = [];
  let size = 0;
  for await (const part of request.body) {
    size += part.byteLength;
    if (size > max) throw new Refusal(413, 'too_large');
    parts.push(part);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.byteLength; }
  return all.buffer;
}

/** Proves the request was made just now by the phone holding this key, and returns that phone's id. */
async function phone(request, url, body) {
  const time = request.headers.get('x-frosted-time') || '';
  if (!/^\d{13}$/.test(time)) throw new Refusal(401, 'not_signed');
  if (Math.abs(Date.now() - Number(time)) > CLOCK_SLACK) throw new Refusal(401, 'wrong_clock');
  const who = await signer(request.headers.get('x-frosted-key') || '', request.headers.get('x-frosted-signature') || '',
    [request.method, url.host, url.pathname, time, await sha256(body)]);
  if (!who) throw new Refusal(401, 'not_signed');
  return who;
}

function json(body) {
  let value;
  try { value = JSON.parse(new TextDecoder().decode(body)); } catch { /* handled below */ }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Refusal(400, 'bad_request');
  return value;
}

const need = (value, pattern) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Refusal(400, 'bad_request');
  return value;
};
const card = (value) => {
  if (typeof value !== 'string' || !value || value.length > MAX_CARD) throw new Refusal(400, 'bad_request');
  return value;
};
const hashes = (value = []) => {
  if (!Array.isArray(value) || value.length > 256) throw new Refusal(400, 'bad_request');
  return value.map((hash) => need(hash, HASH));
};

function envelope(request) {
  const ttl = request.headers.get('x-frosted-ttl') ?? '';
  if (!/^\d{1,7}$/.test(ttl) || Number(ttl) > MAX_TTL) throw new Refusal(400, 'bad_ttl');
  return { id: need(request.headers.get('x-frosted-id'), MESSAGE_ID), ttl: Number(ttl) };
}

async function bearer(request) {
  const token = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization') || '')?.[1];
  if (!token) throw new Refusal(403, 'not_allowed');
  return sha256(token);
}

const inbox = (env, device) => env.INBOX.getByName(device);

// ---- what each address does ----

async function sendToPhone({ request, env, id: device }) {
  const { id, ttl } = envelope(request);
  const via = await bearer(request);
  const data = await read(request, MAX_PAYLOAD);
  if (!data.byteLength) throw new Refusal(400, 'bad_request');
  const result = await inbox(env, device).deliver({ via, id, ttl, data });
  if (result === 'gone') throw new Refusal(403, 'not_allowed');
  if (result === 'busy') throw new Refusal(429, 'too_many', { retryAfter: 60 });
  if (result === 'full') throw new Refusal(507, 'queue_full');
  return { status: 202, body: {} };
}

async function readProfile({ request, env, id: device }) {
  const data = await inbox(env, device).profile(await bearer(request));
  if (data === null) throw new Refusal(403, 'not_allowed');
  return { status: 200, data };
}

// A room writes to its members' queues, so the token has to work before the room takes it.
async function roomToken(env, me, value) {
  const token = need(value, SECRET);
  if (!await inbox(env, me).holds(await sha256(token))) throw new Refusal(409, 'token_unknown');
  return token;
}

const connect = ({ request, env, id: device }) => {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new Refusal(426, 'websocket_only');
  return inbox(env, device).fetch(request);
};

// Signed requests: `max` bytes are read, the signature is checked, then `run` gets the phone's id.
const signed = (max, run) => async (context) => {
  const body = await read(context.request, max);
  return run({ ...context, body, me: await phone(context.request, context.url, body) });
};
const inRoom = (max, run) => signed(max, (c) => run(c, c.env.ROOM.getByName(c.id)));

const routes = [
  ['GET', /^\/v1\/status$/, () => ({ status: 200, body: { protocol: 1, maxPayload: MAX_PAYLOAD, maxTtl: MAX_TTL } })],

  ['GET', /^\/v1\/socket\/([0-9a-f]{64})$/, connect],
  ['POST', /^\/v1\/send\/([0-9a-f]{64})$/, sendToPhone],
  ['GET', /^\/v1\/profile\/([0-9a-f]{64})$/, readProfile],

  ['POST', /^\/v1\/tokens$/, signed(MAX_JSON, ({ env, me, body }) => {
    const { add, remove } = json(body);
    return inbox(env, me).tokens({ add: hashes(add), remove: hashes(remove) });
  })],
  ['POST', /^\/v1\/pull$/, signed(MAX_JSON, ({ env, me, body }) => {
    const { ack = [] } = json(body);
    if (!Array.isArray(ack)) throw new Refusal(400, 'bad_request');
    return inbox(env, me).pull({ ack });
  })],
  ['PUT', /^\/v1\/profile$/, signed(MAX_PROFILE, ({ env, me, body }) => inbox(env, me).setProfile(body))],
  ['DELETE', /^\/v1\/device$/, signed(0, ({ env, me }) => inbox(env, me).forget())],

  ['PUT', /^\/v1\/rooms\/([0-9a-f]{32})$/, inRoom(MAX_JSON, async ({ env, request, me, id, body }, room) => {
    const b = json(body);
    const wanted = { me, room: id, proofHash: need(b.proofHash, HASH), card: card(b.card), token: await roomToken(env, me, b.token) };
    await limit(env.NEW_ROOMS, visitor(request));
    return room.create(wanted);
  })],
  ['GET', /^\/v1\/rooms\/([0-9a-f]{32})$/, inRoom(0, ({ me }, room) => room.look({ me }))],
  ['PATCH', /^\/v1\/rooms\/([0-9a-f]{32})$/, inRoom(MAX_JSON, ({ me, body }, room) => {
    const b = json(body);
    if (!b.proofHash && !b.card && !b.remove) throw new Refusal(400, 'bad_request');
    return room.change({ me, proofHash: b.proofHash && need(b.proofHash, HASH), card: b.card && card(b.card), remove: b.remove && need(b.remove, DEVICE) });
  })],
  ['DELETE', /^\/v1\/rooms\/([0-9a-f]{32})$/, inRoom(0, ({ me }, room) => room.end({ me }))],
  ['POST', /^\/v1\/rooms\/([0-9a-f]{32})\/join$/, inRoom(MAX_JSON, async ({ env, me, body }, room) => {
    const b = json(body);
    const proof = need(b.proof, SECRET);
    return room.join({ me, proof, token: await roomToken(env, me, b.token) });
  })],
  ['POST', /^\/v1\/rooms\/([0-9a-f]{32})\/leave$/, inRoom(0, ({ me }, room) => room.leave({ me }))],
  ['POST', /^\/v1\/rooms\/([0-9a-f]{32})\/send$/, inRoom(MAX_PAYLOAD, ({ request, me, body }, room) => {
    if (!body.byteLength) throw new Refusal(400, 'bad_request');
    return room.send({ me, ...envelope(request), data: body });
  })],
];

export default {
  async fetch(request, env) {
    const headers = {
      'access-control-allow-origin': APP_ORIGIN,
      'access-control-allow-headers': 'authorization, content-type, x-frosted-id, x-frosted-key, x-frosted-signature, x-frosted-time, x-frosted-ttl',
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE',
      'access-control-max-age': '86400',
      'cache-control': 'no-store',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const answer = ({ status, body, data }) => {
      if (data) return new Response(data, { status, headers: { ...headers, 'content-type': 'application/octet-stream' } });
      return new Response(body ? JSON.stringify(body) : null,
        { status, headers: body ? { ...headers, 'content-type': 'application/json' } : headers });
    };
    try {
      const url = new URL(request.url);
      for (const [method, path, run] of routes) {
        const match = method === request.method && path.exec(url.pathname);
        if (!match) continue;
        await limit(env.REQUESTS, visitor(request));
        const result = await run({ request, env, url, id: match[1] });
        return result instanceof Response ? result : answer(result);
      }
      throw new Refusal(404, 'no_such_route');
    } catch (e) {
      if (e instanceof Refusal) return answer(e);
      console.error('Relay error:', e.message);
      return answer({ status: 500, body: { error: 'server_error' } });
    }
  },
};
