// Runs the relay in Cloudflare's own runtime (workerd) and drives it with several phones at once.
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, hkdfSync, randomBytes, scryptSync } from 'node:crypto';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const HOST = 'relay.test';
const files = ['worker.js', 'inbox.js', 'room.js', 'common.js'];
const options = (bindings = {}, limits = {}, persist = {}) => convertV4MiniflareOptions({
  ...persist,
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

let relay;
before(async () => { relay = new Miniflare(options()); await relay.ready; });
after(() => relay.dispose());

const secret = (n = 32) => randomBytes(n).toString('hex');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 200; i++) { if (check()) return; await sleep(20); }
  assert.fail('Timed out waiting for ' + what);
}

class Phone {
  constructor(server = relay) {
    this.server = server;
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.key = publicKey.export({ type: 'spki', format: 'der' });
    this.privateKey = privateKey;
    this.id = hash(this.key);
    this.got = [];
  }

  sign(...lines) {
    return createSign('SHA256').update(['frosted-relay-v1', ...lines].join('\n')).sign(this.privateKey, 'base64');
  }

  async call(method, path, body, { time = Date.now(), headers = {}, signedBody } = {}) {
    const bytes = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const response = await this.server.dispatchFetch(`https://${HOST}${path}`, {
      method, body: bytes.length ? bytes : undefined,
      headers: {
        'x-frosted-key': this.key.toString('base64'), 'x-frosted-time': String(time),
        'x-frosted-signature': this.sign(method, HOST, path, String(time), hash(signedBody ?? bytes)), ...headers,
      },
    });
    const text = await response.text();
    return { status: response.status, ...(text ? JSON.parse(text) : {}) };
  }

  /** Makes a token that lets its holder write to this phone. */
  async allow() {
    const token = secret();
    assert.equal((await this.call('POST', '/v1/tokens', { add: [hash(token)] })).status, 204);
    return token;
  }

  async connect() {
    const response = await this.server.dispatchFetch(`https://${HOST}/v1/socket/${this.id}`, { headers: { upgrade: 'websocket' } });
    assert.equal(response.status, 101);
    const socket = response.webSocket;
    this.socket = socket;
    const ready = new Promise((resolve, reject) => {
      socket.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data);
        if (message.type === 'challenge') this.answer(socket, message.challenge);
        else if (message.type === 'ready') resolve(message);
        else {
          this.got.push({ ...message, text: Buffer.from(message.data, 'base64').toString() });
          if (this.confirms !== false && message.seq) socket.send(JSON.stringify({ type: 'ack', seq: [message.seq] }));
        }
      });
      socket.addEventListener('close', (event) => { this.closed = event.code; reject(new Error('closed ' + event.code)); });
    });
    ready.catch(() => {});
    socket.accept();
    return ready;
  }

  answer(socket, challenge) {
    socket.send(JSON.stringify({ type: 'auth', key: this.key.toString('base64'), signature: this.sign('SOCKET', HOST, this.id, challenge) }));
  }

  texts() { return this.got.filter((m) => m.type === 'message').map((m) => m.text); }
  events() { return this.got.filter((m) => m.type === 'event').map((m) => JSON.parse(m.text)); }
}

async function send(to, token, text, { ttl = 3600, id = secret(16), server = relay, headers } = {}) {
  const response = await server.dispatchFetch(`https://${HOST}/v1/send/${to}`, {
    method: 'POST', body: text,
    headers: { authorization: 'Bearer ' + token, 'x-frosted-ttl': String(ttl), 'x-frosted-id': id, ...headers },
  });
  await response.text();
  return response.status;
}

// What the app will do with a room code and PIN (PROTOCOL.md, "Room codes").
function roomKeys(code, pin) {
  const derive = (key, label) => Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), 'frosted-room-v1 ' + label, 32));
  const stretched = scryptSync(pin, code, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { id: derive(code, 'id').subarray(0, 16).toString('hex'), proof: derive(stretched, 'proof').toString('hex') };
}

async function newRoom(owner, pin = '4821') {
  const code = randomBytes(16);
  const { id, proof } = roomKeys(code, pin);
  const made = await owner.call('PUT', '/v1/rooms/' + id, { proofHash: hash(proof), card: 'sealed-card', token: await owner.allow() });
  assert.equal(made.status, 201);
  return { code, id, proof, path: '/v1/rooms/' + id };
}
const say = (phone, room, text, ttl = 3600) =>
  phone.call('POST', room.path + '/send', Buffer.from(text), { headers: { 'x-frosted-ttl': String(ttl), 'x-frosted-id': secret(16) } });
const join = async (phone, room, proof = room.proof) => phone.call('POST', room.path + '/join', { proof, token: await phone.allow() });

test('a message waits for a phone that is off, arrives once, and is then gone', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  assert.equal(await send(jay.id, token, 'one'), 202);
  assert.equal(await send(jay.id, token, 'two'), 202);
  assert.deepEqual(await jay.connect(), { type: 'ready', enrolled: true });
  await until(() => jay.got.length === 2, 'waiting messages');
  assert.deepEqual(jay.texts(), ['one', 'two']);
  assert.equal(jay.got[0].via, hash(token));
  assert.equal(await send(jay.id, token, 'three'), 202);
  await until(() => jay.got.length === 3, 'a live message');
  await sleep(100);
  assert.deepEqual((await jay.call('POST', '/v1/pull', {})).messages, []);
});

test('unconfirmed messages come again after a dropped connection, and a retry is not doubled', async () => {
  const jay = new Phone();
  const token = await jay.allow(), id = secret(16);
  await send(jay.id, token, 'hello', { id });
  await send(jay.id, token, 'hello', { id });
  jay.confirms = false;
  await jay.connect();
  await until(() => jay.got.length === 1, 'first delivery');
  jay.socket.close();
  await jay.connect();
  await until(() => jay.got.length === 2, 'second delivery');
  assert.equal(jay.got[0].seq, jay.got[1].seq);
  assert.equal((await jay.call('POST', '/v1/pull', { ack: [jay.got[0].seq] })).messages.length, 0);
});

test('a long backlog arrives whole and in order', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  for (let i = 0; i < 100; i++) assert.equal(await send(jay.id, token, String(i)), 202);
  const first = await jay.call('POST', '/v1/pull', {});
  assert.equal(first.messages.length, 32);
  assert.equal(first.more, true);
  await jay.connect();
  await until(() => jay.got.length === 100, 'the backlog');
  assert.deepEqual(jay.texts(), Array.from({ length: 100 }, (_, i) => String(i)));
});

test('only a holder of a live token can write, and unknown phones look the same', async () => {
  const jay = new Phone();
  const token = await jay.allow(), other = await jay.allow();
  assert.equal(await send(jay.id, secret(), 'spam'), 403);
  assert.equal(await send(new Phone().id, token, 'nobody'), 403);
  await send(jay.id, token, 'before the block');
  assert.equal((await jay.call('POST', '/v1/tokens', { remove: [hash(token)] })).status, 204);
  assert.equal(await send(jay.id, token, 'after the block'), 403);
  assert.equal(await send(jay.id, other, 'friend'), 202);
  assert.deepEqual((await jay.call('POST', '/v1/pull', {})).messages.map((m) => Buffer.from(m.data, 'base64').toString()), ['friend']);
});

test('requests must be signed by the phone, for this body and just now', async () => {
  const jay = new Phone(), eve = new Phone();
  const token = await jay.allow();
  await send(jay.id, token, 'private');
  assert.equal((await jay.call('POST', '/v1/pull', { ack: [1] }, { signedBody: '{}' })).error, 'not_signed');
  assert.equal((await jay.call('POST', '/v1/pull', {}, { time: Date.now() - 10 * 60_000 })).error, 'wrong_clock');
  assert.equal((await eve.call('POST', '/v1/pull', {}, { headers: { 'x-frosted-key': jay.key.toString('base64') } })).error, 'not_signed');
  assert.equal((await eve.call('POST', '/v1/pull', {})).error, 'not_enrolled');
  // Eve opens Jay's connection but can only sign as Eve.
  const fake = new Phone();
  fake.id = jay.id;
  await assert.rejects(fake.connect(), /closed 4001/);
  assert.equal(fake.got.length, 0);
});

test('a second connection replaces the first', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  await jay.connect();
  const old = jay.socket;
  await jay.connect();
  await until(() => jay.closed === 4004, 'the first connection to close');
  await send(jay.id, token, 'once');
  await until(() => jay.got.length === 1, 'the message');
  assert.notEqual(old, jay.socket);
});

test('messages expire, and typing notices are never stored', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  await send(jay.id, token, 'typing', { ttl: 0 });
  await send(jay.id, token, 'short', { ttl: 1 });
  await send(jay.id, token, 'long', { ttl: 60 });
  await sleep(1200);
  await jay.connect();
  await until(() => jay.got.length === 1, 'the message that lasts');
  assert.deepEqual(jay.texts(), ['long']);
  await send(jay.id, token, 'typing', { ttl: 0 });
  await until(() => jay.got.length === 2, 'a typing notice');
  assert.equal(jay.got[1].seq, undefined);
});

test('size, lifetime and queue limits hold', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  assert.equal(await send(jay.id, token, Buffer.alloc(256 * 1024 + 1)), 413);
  assert.equal(await send(jay.id, token, 'x', { ttl: 15 * 86400 }), 400);
  assert.equal(await send(jay.id, token, 'x', { id: 'short' }), 400);
  assert.equal(await send(jay.id, token, ''), 400);
  const big = Buffer.alloc(256 * 1024, 7);
  for (let i = 0; i < 64; i++) assert.equal(await send(jay.id, token, big), 202);
  assert.equal(await send(jay.id, token, 'one too many'), 507);
  jay.got.length = 0;
  await jay.connect();
  await until(() => jay.got.length === 64, 'the big messages');
  assert.equal(await send(jay.id, token, 'room again'), 202);
});

test('one contact cannot flood a phone', async () => {
  const jay = new Phone();
  const noisy = await jay.allow(), quiet = await jay.allow();
  const seen = new Set();
  // Enough to pass the limit even if a minute turns over halfway.
  for (let i = 0; i < 500 && !seen.has(429); i++) seen.add(await send(jay.id, noisy, 'spam', { ttl: 0 }));
  assert.ok(seen.has(429));
  assert.equal(await send(jay.id, quiet, 'hi'), 202);
});

test('a sealed profile can be read with a token only', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  const get = (t) => relay.dispatchFetch(`https://${HOST}/v1/profile/${jay.id}`, { headers: { authorization: 'Bearer ' + t } });
  assert.equal((await jay.call('PUT', '/v1/profile', Buffer.from('sealed socials and spots'))).status, 204);
  assert.equal(await (await get(token)).text(), 'sealed socials and spots');
  assert.equal((await get(secret())).status, 403);
  assert.equal((await jay.call('PUT', '/v1/profile', Buffer.alloc(64 * 1024 + 1))).status, 413);
});

test('deleting a phone removes everything', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  await send(jay.id, token, 'x');
  assert.equal((await jay.call('DELETE', '/v1/device')).status, 204);
  assert.equal(await send(jay.id, token, 'x'), 403);
  assert.equal((await jay.call('POST', '/v1/pull', {})).status, 404);
  await jay.allow(); // and it can start again
});

test('five phones talk in a PIN room', async () => {
  const phones = Array.from({ length: 5 }, () => new Phone());
  const [owner, ...friends] = phones;
  const room = await newRoom(owner);
  for (const friend of friends) assert.equal((await join(friend, room)).status, 200);
  // The last two have their phones off.
  for (const phone of phones.slice(0, 3)) await phone.connect();
  const replies = await Promise.all(phones.map((phone, i) => say(phone, room, 'from ' + i)));
  assert.deepEqual(replies.map((r) => [r.status, r.missed]), phones.map(() => [202, 0]));
  for (const phone of phones.slice(3)) await phone.connect();
  for (const [i, phone] of phones.entries()) {
    await until(() => phone.texts().length === 4, 'messages for ' + i);
    assert.deepEqual(phone.texts().sort(), [0, 1, 2, 3, 4].filter((n) => n !== i).map((n) => 'from ' + n));
    for (const m of phone.got.filter((g) => g.type === 'message')) {
      assert.equal(m.room, room.id);
      assert.equal(m.sender, phones[Number(m.text.slice(5))].id);
    }
  }
  assert.deepEqual(owner.events().map((e) => e.event), ['joined', 'joined', 'joined', 'joined']);
  const seen = await friends[0].call('GET', room.path);
  assert.equal(seen.card, 'sealed-card');
  assert.deepEqual(seen.members.map((m) => m.owner), [true, false, false, false, false]);
});

test('wrong PINs lock the room, even when guessed all at once', async () => {
  const owner = new Phone(), eve = new Phone(), friend = new Phone();
  const room = await newRoom(owner, '4821');
  const token = await eve.allow();
  const guesses = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    eve.call('POST', room.path + '/join', { proof: roomKeys(room.code, String(1000 + i)).proof, token })));
  assert.equal(guesses.filter((g) => g.error === 'wrong_pin').length, 5);
  assert.equal(guesses.filter((g) => g.error === 'locked').length, 15);
  // The right PIN waits too, or guessing could go on. A new PIN from the owner opens the room again.
  assert.equal((await join(friend, room)).error, 'locked');
  const next = roomKeys(room.code, '9173').proof;
  assert.equal((await owner.call('PATCH', room.path, { proofHash: hash(next), card: 'new-card' })).status, 200);
  assert.equal((await join(friend, room, next)).card, 'new-card');
  assert.equal((await join(eve, room)).error, 'wrong_pin');
});

test('outsiders learn nothing about a room and cannot write to it', async () => {
  const owner = new Phone(), eve = new Phone();
  const room = await newRoom(owner);
  await eve.allow();
  assert.equal((await eve.call('GET', room.path)).status, 404);
  assert.equal((await eve.call('GET', '/v1/rooms/' + secret(16))).status, 404);
  assert.equal((await say(eve, room, 'hi')).status, 404);
  assert.equal((await eve.call('PATCH', room.path, { card: 'mine' })).status, 404);
  assert.equal((await eve.call('PUT', room.path, { proofHash: hash('x'), card: 'mine', token: await eve.allow() })).error, 'room_exists');
  assert.equal((await eve.call('POST', room.path + '/join', { proof: room.proof, token: secret() })).error, 'token_unknown');
});

test('the owner can remove someone, and only the owner', async () => {
  const [owner, friend, pest] = [new Phone(), new Phone(), new Phone()];
  const room = await newRoom(owner);
  await join(friend, room);
  await join(pest, room);
  assert.equal((await friend.call('PATCH', room.path, { remove: pest.id })).error, 'owner_only');
  const after = await owner.call('PATCH', room.path, { remove: pest.id });
  assert.deepEqual(after.members.map((m) => m.device), [owner.id, friend.id]);
  assert.equal((await say(pest, room, 'still here?')).status, 404);
  assert.equal((await join(pest, room)).error, 'removed');
  await say(owner, room, 'gone now');
  await pest.connect();
  await until(() => pest.events().some((e) => e.event === 'removed'), 'the notice');
  await sleep(100);
  assert.deepEqual(pest.texts(), []);
});

test('rooms outlive their owner, and close when empty or ended', async () => {
  const [owner, friend, last] = [new Phone(), new Phone(), new Phone()];
  const room = await newRoom(owner);
  await join(friend, room);
  await join(last, room);
  assert.equal((await owner.call('POST', room.path + '/leave')).status, 204);
  assert.deepEqual((await friend.call('GET', room.path)).members, [{ device: friend.id, owner: true }, { device: last.id, owner: false }]);
  // Deleting the app's data counts as leaving at the next message.
  await friend.call('DELETE', '/v1/device');
  await say(last, room, 'anyone?');
  assert.deepEqual((await last.call('GET', room.path)).members, [{ device: last.id, owner: true }]);
  assert.equal((await last.call('DELETE', room.path)).status, 204);
  assert.equal((await last.call('GET', room.path)).status, 404);
});

test('unused queues and rooms are deleted, and visitors are limited', async () => {
  const short = new Miniflare(options({ KEEP_IDLE_DAYS: String(1.5 / 86400) }, { rooms: 1 }));
  try {
    const jay = new Phone(short);
    const room = await newRoom(jay);
    assert.equal((await jay.call('PUT', '/v1/rooms/' + secret(16), { proofHash: hash('x'), card: 'c', token: await jay.allow() })).error, 'too_many');
    await sleep(2500);
    assert.equal((await jay.call('POST', '/v1/pull', {})).error, 'not_enrolled');
    assert.equal((await jay.call('GET', room.path)).status, 404);
  } finally { await short.dispose(); }
});

test('a connected phone still gets messages after the relay has gone to sleep', async () => {
  const jay = new Phone();
  const token = await jay.allow();
  await jay.connect();
  await sleep(12_000); // the runtime puts an idle object to sleep after ten seconds and keeps its connection
  assert.equal(await send(jay.id, token, 'wake up'), 202);
  await until(() => jay.got.length === 1, 'the message');
  await sleep(100);
  assert.equal((await jay.call('POST', '/v1/pull', {})).messages.length, 0);
});

test('a queue survives the relay restarting', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const dir = mkdtempSync('/tmp/relay-');
  let server = new Miniflare(options({}, {}, { resourcePersistencePath: dir }));
  const jay = new Phone(server);
  const token = await jay.allow();
  assert.equal(await send(jay.id, token, 'kept', { server }), 202);
  await server.dispose();
  server = new Miniflare(options({}, {}, { resourcePersistencePath: dir }));
  try {
    jay.server = server;
    await jay.connect();
    await until(() => jay.got.length === 1, 'the kept message');
    assert.deepEqual(jay.texts(), ['kept']);
  } finally { await server.dispose(); rmSync(dir, { recursive: true, force: true }); }
});
