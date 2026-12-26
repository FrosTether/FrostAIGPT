// Runs the directory against real SQLite with a fake texting service. node server/phone-directory/test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test, { beforeEach } from 'node:test';
import worker from './worker.js';

let env, db, texts, gatewayStatus, twilioCode, ip;
const realNow = Date.now;
let clock = 0;
Date.now = () => realNow() + clock;
const later = (seconds) => { clock += seconds * 1000; };

function d1(sqlite) {
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    run: async () => sqlite.prepare(sql).run(...args),
  });
  return { prepare: statement, batch: (all) => Promise.all(all.map((s) => s.run())) };
}

globalThis.fetch = async (url, init) => {
  if (url.startsWith('https://verify.twilio.com/v2/Services/VA1/')) {
    if (url.endsWith('/Verifications')) { texts.push({ to: init.body.get('To') }); return Response.json({ status: 'pending' }, { status: 201 }); }
    return Response.json({ status: init.body.get('Code') === twilioCode ? 'approved' : 'pending' });
  }
  assert.equal(url, 'https://api.sms-gate.app/3rdparty/v1/messages');
  const body = JSON.parse(init.body);
  if (gatewayStatus !== 202) return new Response('', { status: gatewayStatus });
  texts.push({ to: body.phoneNumbers[0], code: /\b\d{6}\b/.exec(body.textMessage.text)[0] });
  return new Response('{}', { status: 202 });
};

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  texts = []; gatewayStatus = 202; twilioCode = '424242'; ip = '192.0.2.1';
  env = { DB: d1(db), PEPPER: 'p'.repeat(32), SMS_PROVIDER: 'smsgate', SMSGATE_USER: 'u', SMSGATE_PASSWORD: 'p',
    ALLOWED_PREFIXES: '+1', MAX_TEXTS_PER_DAY: '50' };
});

// A phone signs in DER, as Android's keystore does.
const newPhone = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { privateKey, device: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
};
let phone = newPhone();

async function call(method, path, body, token, { by = phone, time = Date.now(), sent } = {}) {
  const text = body ? JSON.stringify(body) : '';
  const signature = sign('sha256', Buffer.from(['frosted-directory-v1', method, path, time, text].join('\n')), by.privateKey).toString('base64');
  const res = await worker.fetch(new Request('https://d.test' + path, { method, body: (sent ? JSON.stringify(sent) : text) || undefined,
    headers: { 'cf-connecting-ip': ip, 'x-frosted-time': String(time), 'x-frosted-signature': signature, ...(token && { authorization: 'Bearer ' + token }) } }), env);
  const answer = await res.text();
  return { status: res.status, ...(answer && JSON.parse(answer)) };
}
const ALICE = '+12125550101', BOB = '+12125550102';
const start = (number, address = 'a@x.example') => call('POST', '/v1/start', { number, address, device: phone.device });
const verify = (session, number, code) => call('POST', '/v1/verify', { session, number, code });
async function register(number, address) {
  const { session } = await start(number, address);
  return (await verify(session, number, texts.at(-1).code)).token;
}
const wrong = (code) => (code === '000000' ? '000001' : '000000');

test('two people register and find each other; removal hides again', async () => {
  const alice = await register(ALICE, 'Alice@x.example');
  const qore = 'ab'.repeat(32) + '@qore', bob = await register(BOB, qore);
  assert.equal((await call('POST', '/v1/lookup', { number: ALICE }, bob)).address, 'alice@x.example');
  assert.equal((await call('POST', '/v1/lookup', { number: BOB }, alice)).address, qore);
  assert.equal((await call('DELETE', '/v1/registration', null, bob)).status, 204);
  assert.equal((await call('POST', '/v1/lookup', { number: BOB }, alice)).status, 404);
  assert.equal((await call('POST', '/v1/lookup', { number: ALICE }, bob)).status, 401);
});

test('lookup needs a registration', async () => {
  await register(ALICE, 'a@x.example');
  assert.equal((await call('POST', '/v1/lookup', { number: ALICE })).status, 401);
  assert.equal((await call('POST', '/v1/lookup', { number: ALICE }, 'f'.repeat(64))).status, 401);
});

test('five wrong codes burn the session, even for the right code', async () => {
  const { session } = await start(ALICE);
  const { code } = texts[0];
  for (let left = 4; left >= 0; left--) {
    const r = await verify(session, ALICE, wrong(code));
    assert.deepEqual([r.status, r.attemptsLeft], [403, left]);
  }
  assert.equal((await verify(session, ALICE, code)).status, 410);
});

test('a code works once, for its own number, and expires', async () => {
  const a = await start(ALICE);
  assert.equal((await verify(a.session, BOB, texts[0].code)).status, 410);
  const both = await Promise.all([verify(a.session, ALICE, texts[0].code), verify(a.session, ALICE, texts[0].code)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 410]);
  const b = await start(BOB);
  later(601);
  assert.equal((await verify(b.session, BOB, texts[1].code)).status, 410);
});

test('registering a number again replaces the old owner', async () => {
  const old = await register(ALICE, 'old@x.example');
  later(61);
  const fresh = await register(ALICE, 'new@x.example');
  assert.equal((await call('POST', '/v1/lookup', { number: ALICE }, old)).status, 401);
  assert.equal((await call('POST', '/v1/lookup', { number: ALICE }, fresh)).address, 'new@x.example');
});

test('text limits: resend wait, per number, per visitor, whole service', async () => {
  assert.equal((await start(ALICE)).status, 200);
  const soon = await start(ALICE);
  assert.equal(soon.status, 429);
  assert.ok(soon.retryAfter > 0 && soon.retryAfter <= 60);
  for (let i = 0; i < 4; i++) { later(61); ip = '198.51.100.' + i; assert.equal((await start(ALICE)).status, 200); }
  later(61);
  assert.equal((await start(ALICE)).status, 429);

  let sent = 0;
  for (let i = 0; i < 12; i++) {
    ip = '2001:db8:1:2::' + (i + 1); // one household
    if ((await start('+1212555020' + i % 10 + '')).status === 200) sent++;
  }
  assert.equal(sent, 10);

  env.MAX_TEXTS_PER_DAY = String(texts.length);
  ip = '203.0.113.9';
  assert.equal((await start('+13125550199')).status, 429);
  later(86401);
  assert.equal((await start('+13125550198')).status, 200);
});

test('only allowed countries and real-looking numbers are texted', async () => {
  for (const n of ['+18765550101', '+19005550101', '+447700900123']) assert.equal((await start(n)).status, 403, n);
  for (const n of ['2125550101', '+1212555010', '+11125550101', null]) assert.equal((await start(n)).status, 400, String(n));
  assert.equal((await start(ALICE, 'not an address')).status, 400);
  assert.equal(texts.length, 0);
});

test('stays off without secrets, and a failed text leaves nothing behind', async () => {
  gatewayStatus = 500;
  assert.equal((await start(ALICE)).status, 502);
  assert.equal(db.prepare('SELECT count(*) n FROM pending').get().n, 0);
  for (const change of [{ PEPPER: 'short' }, { SMS_PROVIDER: '' }, { SMS_PROVIDER: 'constructor' }, { SMSGATE_PASSWORD: '' }]) {
    const saved = env;
    env = { ...env, ...change };
    assert.equal((await call('GET', '/v1/status')).ready, false);
    assert.equal((await start(BOB)).status, 503);
    env = saved;
  }
  assert.equal((await call('GET', '/v1/status')).ready, true);
});

test('the database never holds a readable number, code or token', async () => {
  const token = await register(ALICE, 'a@x.example');
  await start(BOB);
  const dump = JSON.stringify(['registrations', 'pending', 'limits'].map((t) => db.prepare('SELECT * FROM ' + t).all()));
  for (const secret of [ALICE.slice(1), BOB.slice(1), texts[1].code + '"', token, ip]) assert.ok(!dump.includes(secret));
});

test('Twilio Verify checks its own codes', async () => {
  Object.assign(env, { SMS_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_VERIFY_SID: 'VA1' });
  const { session } = await start(ALICE);
  assert.equal(texts[0].to, ALICE);
  assert.equal((await verify(session, ALICE, '111111')).status, 403);
  assert.equal((await verify(session, ALICE, '424242')).status, 200);
});

test('lookups are capped per person', async () => {
  const token = await register(ALICE, 'a@x.example');
  for (let i = 0; i < 100; i++) assert.equal((await call('POST', '/v1/lookup', { number: BOB }, token)).status, 404);
  assert.equal((await call('POST', '/v1/lookup', { number: BOB }, token)).status, 429);
});

test('a registration only works on the phone that made it', async () => {
  const token = await register(ALICE, 'a@x.example');
  const look = (options) => call('POST', '/v1/lookup', { number: ALICE }, token, options);
  assert.equal((await look()).status, 200);
  for (let i = 0; i < 40; i++) assert.equal((await look()).status, 200); // signature lengths vary in DER
  assert.equal((await look({ by: newPhone() })).error, 'wrong_phone');
  assert.equal((await look({ sent: { number: BOB } })).error, 'wrong_phone');
  assert.equal((await look({ time: Date.now() - 301_000 })).error, 'wrong_clock');
  assert.equal((await call('DELETE', '/v1/registration', null, token, { by: newPhone() })).status, 401);
});

test('a code can only be used on the phone that asked for it', async () => {
  const { session } = await start(ALICE);
  const body = { session, number: ALICE, code: texts[0].code };
  assert.equal((await call('POST', '/v1/verify', body, null, { by: newPhone() })).error, 'wrong_phone');
  assert.equal((await call('POST', '/v1/verify', body)).status, 200);
  assert.equal((await call('POST', '/v1/start', { number: BOB, address: 'a@x.example', device: newPhone().device })).error, 'wrong_phone');
  assert.equal((await call('POST', '/v1/start', { number: BOB, address: 'a@x.example' })).error, 'wrong_phone');
  assert.equal(texts.length, 1);
});

test('moving a number to a new phone shows up in lookups', async () => {
  const bob = await register(BOB, 'b@x.example');
  const bobPhone = phone;
  await register(ALICE, 'a@x.example');
  const look = () => call('POST', '/v1/lookup', { number: ALICE }, bob, { by: bobPhone });
  const before = await look();
  later(61);
  await register(ALICE, 'a@x.example');
  assert.equal((await look()).device, before.device);
  later(61);
  phone = newPhone();
  await register(ALICE, 'a@x.example');
  phone = bobPhone;
  const after = await look();
  assert.equal(after.address, before.address);
  assert.notEqual(after.device, before.device);
});
