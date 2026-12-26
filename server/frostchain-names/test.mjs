// Runs the registry against real SQLite and the sound files against real codecs. Needs Node 24 (ML-DSA) and ffmpeg.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { beforeEach } from 'node:test';
import { pack, unpack } from './zip.js';
import { decodeAddress, encodeAddress, fotrId, hex, unhex, validName } from './address.js';
import { wavSamples } from '../../assets/frosted/demodulate.js';
import { openSoundKey } from '../../assets/frosted/fotr.js';
import { makePair, openFrost, openSpend, qoinLock, saveAgain, suggestPassword, withWallet, wowneroKeys, person as personOf } from './soundkey.js';
import { site } from './worker.js';
import { contactProblem, startHeight, wowneroJson } from './wallet.js';
import { isWowneroAddress } from './wownero.js';

const vectors = JSON.parse(readFileSync(new URL('./address-vectors.json', import.meta.url), 'utf8'));
const [password, spendPassword] = ['disposable test password', 'another disposable one'];
const files = { 'index.html': '<h1>maker</h1>', 'maker.js': '1', 'style.css': '', 'copy.js': '' };
const worker = site(files);
const alice = await makePair({ name: 'alice', password, spendPassword });
const bob = await makePair({ name: 'bob', password, spendPassword });

let env, ip;
beforeEach(() => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  const statement = (sql, args = []) => ({
    bind: (...a) => statement(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => db.prepare(sql).run(...args),
  });
  env = { DB: { prepare: statement }, PEPPER: 'p'.repeat(32), PUBLIC_ORIGIN: 'https://names.example', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'google secret', BACKUP_SECRET: 'b'.repeat(43), MAX_NAMES_PER_DAY: '500' };
  ip = '192.0.2.1';
});
const get = (path, host = 'names.example') => worker.fetch(new Request(`https://${host}${path}`), env);
async function post(body) {
  const reply = await worker.fetch(new Request('https://names.example/api/names', { method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': ip } }), env);
  return [reply.status, await reply.json()];
}

test('addresses match the shared vectors and never pass as Wownero ones', async () => {
  for (const v of vectors.addresses) {
    assert.equal(await encodeAddress(unhex(v.lock), unhex(v.identityHash)), v.address);
    const back = await decodeAddress(v.address);
    assert.deepEqual([hex(back.lock), hex(back.identityHash)], [v.lock, v.identityHash]);
    assert.equal(fotrId(back.identityHash), v.fotrId);
    assert.match(v.address, /^fr/);
  }
  assert.equal(await decodeAddress(vectors.wownero), null);
  const good = vectors.addresses[0].address;
  for (const at of [0, 5, 40, 96]) assert.equal(await decodeAddress(good.slice(0, at) + (good[at] === '2' ? '3' : '2') + good.slice(at + 1)), null);
});

test('the lock follows frost-wownero’s published vector', () => {
  assert.equal(hex(qoinLock(new Uint8Array(32).fill(7))), 'f53555218a42f622aed4c128ec16acc3f863233f8bf8744433cff1d1cb568f90');
});

test('names follow the FrostQore rule', () => {
  for (const good of ['a', '0', 'frost-core', 'a'.repeat(32)]) assert.ok(validName(good), good);
  for (const bad of ['', '-a', 'a-', 'A', 'a.b', 'é', 'xn--a', 'a\n', 'a'.repeat(33)]) assert.ok(!validName(bad), bad);
});

test('the Frost file opens in the app’s own reader and holds no spend key', async () => {
  const opened = await openSoundKey(alice.frostWav, password);
  assert.equal(opened.qoinAlias, 'alice');
  assert.equal(Buffer.from(opened.sms.identity, 'base64').length, 69);
  assert.deepEqual(Object.keys(alice.person.data).sort(), ['app', 'frostchain', 'made', 'qoinAlias', 'sms', 'v', 'wallet']);
  assert.deepEqual(alice.person.data.frostchain, { v: 1, address: alice.person.address, wownero: alice.person.wownero });
});

test('the two files prove they belong together', async () => {
  assert.equal((await openSpend(wavSamples(alice.spendWav), spendPassword, alice.person)).belongs, true);
  assert.equal((await openSpend(wavSamples(bob.spendWav), spendPassword, alice.person)).belongs, false);
  await assert.rejects(openSpend(wavSamples(alice.spendWav), password, alice.person), /Wrong password/);
  await assert.rejects(openSpend(wavSamples(alice.frostWav), password, alice.person), /spend file/);
  await assert.rejects(openFrost(wavSamples(alice.frostWav), 'not the password at all'), /Wrong password/);
  await assert.rejects(makePair({ name: 'x', password, spendPassword: password }), /different password/);
});

test('Wownero keys and addresses match the shared vectors, and the spend file holds the key', async () => {
  for (const v of vectors.wowneroKeys) assert.deepEqual(wowneroKeys(unhex(v.spend)), { address: v.address, spend: v.spend, view: v.view });
  assert.ok(isWowneroAddress(vectors.wownero));
  assert.ok(!isWowneroAddress(vectors.wownero.slice(0, -1) + (vectors.wownero.endsWith('2') ? '3' : '2')));
  for (const bad of [vectors.addresses[0].address, '', null, 7]) assert.ok(!isWowneroAddress(bad));
  const { wownero } = await openSpend(wavSamples(alice.spendWav), spendPassword, alice.person);
  assert.equal(wownero.address, alice.person.wownero);
  assert.match(wownero.address, /^W[a-zA-Z0-9]{96}$/);
  assert.ok(!JSON.stringify(alice.person.data).includes(wownero.spend));
});

test('the wallet part can watch but not spend, and keeps contacts through saving', async () => {
  const { wownero } = await openSpend(wavSamples(alice.spendWav), spendPassword, alice.person);
  assert.equal(alice.person.wallet.viewKey, wownero.view);
  const changed = await withWallet(alice.person, { contacts: [{ name: 'Bob', address: bob.person.wownero }], note: 'rent' });
  const back = await openFrost(wavSamples(await saveAgain(changed, password)), password);
  assert.deepEqual([back.wallet.contacts[0].name, back.wallet.note, back.address], ['Bob', 'rent', alice.person.address]);
  assert.ok(!JSON.stringify(back.data).includes(wownero.spend));
  await assert.rejects(withWallet(alice.person, { note: 'x'.repeat(5000) }), /full/);
  await assert.rejects(withWallet(alice.person, { viewKey: bob.person.wallet.viewKey }), /damaged/);

  const watch = JSON.parse(wowneroJson('alice', alice.person)), full = JSON.parse(wowneroJson('alice', alice.person, wownero.spend));
  assert.deepEqual([watch.address, watch.viewkey, 'spendkey' in watch], [wownero.address, wownero.view, false]);
  assert.equal(full.spendkey, wownero.spend);

  const relocked = await (await openSpend(wavSamples(alice.spendWav), spendPassword, alice.person)).reseal('passkey1-made by a fingerprint');
  assert.equal((await openSpend(wavSamples(relocked), 'passkey1-made by a fingerprint', alice.person)).belongs, true);
  // New keys for the same person keep what they wrote down.
  const again = await makePair({ name: 'alice', password, spendPassword, existing: changed });
  assert.equal(again.person.wallet.note, 'rent');
  assert.notEqual(again.person.wallet.viewKey, alice.person.wallet.viewKey);
});

test('contacts take real addresses only, and the start height is early', async () => {
  for (const good of [bob.person.wownero, bob.person.address, 'bob.frostchain']) assert.equal(await contactProblem('Bob', good), '', good);
  for (const bad of ['', 'bob', bob.person.wownero.slice(0, -1), 'B.frostchain']) assert.notEqual(await contactProblem('Bob', bad), '', bad);
  assert.notEqual(await contactProblem('', bob.person.address), '');
  // Even if every block had come on time since 2018, or 5% late, the scan starts before the wallet existed.
  const now = Date.UTC(2026, 11, 26);
  assert.ok(startHeight(now) < 514_000 + (now - Date.UTC(2023, 3, 1)) / 300_000 * 0.95);
  assert.ok(startHeight(now) > 800_000);
});

test('a file with only a Qoin address still claims, and signing covers the Wownero address', async () => {
  const { wownero, ...frostchain } = alice.person.data.frostchain;
  const older = await personOf({ ...alice.person.data, frostchain, wallet: undefined });
  const claim = older.request('claim', 'alice');
  assert.equal('wownero' in claim, false);
  assert.equal((await post({ ...claim, wownero }))[1].error, 'bad_signature');
  assert.equal((await post(claim))[0], 201);
  assert.equal((await (await get('/api/names/alice')).json()).wownero, null);
  assert.equal((await post({ ...alice.person.request('claim', 'alice', Date.now() + 5), wownero: bob.person.wownero }))[1].error, 'bad_signature');
  assert.equal((await post({ ...alice.person.request('claim', 'alice', Date.now() + 5), wownero: 'Wo' }))[1].error, 'bad_address');
  assert.equal((await post(alice.person.request('claim', 'alice', Date.now() + 5)))[0], 200);
  assert.equal((await (await get('/api/names/alice')).json()).wownero, alice.person.wownero);
});

test('a file from before addresses existed keeps its identity and gains one', async () => {
  const { frostchain, ...old } = alice.person.data;
  const again = await makePair({ name: 'alice', password, spendPassword, existing: { ...alice.person, data: { ...old, jid: 'a@example.org' } } });
  assert.deepEqual(again.person.data.sms, old.sms);
  assert.equal(again.person.data.jid, 'a@example.org');
  assert.equal(again.person.fotrId, alice.person.fotrId);
  assert.notEqual(again.person.address, alice.person.address);
});

test('suggested passwords are long enough and differ', () => {
  assert.match(suggestPassword(), /^[2-9a-zA]{5}(-[2-9a-zA]{5}){3}$/);
  assert.notEqual(suggestPassword(), suggestPassword());
});

test('both files survive a music site’s re-encoding', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'frost-'));
  const through = (wav, name, ...args) => {
    writeFileSync(join(dir, 'in.wav'), Buffer.from(wav));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(dir, 'in.wav'), ...args, join(dir, name)]);
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, name), '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1e9 });
    return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  };
  try {
    for (const [name, ...args] of [['a.mp3', '-b:a', '128k'], ['a.m4a', '-b:a', '64k'], ['a.opus', '-b:a', '64k'],
      ['b.mp3', '-ac', '2', '-ar', '44100', '-b:a', '128k', '-af', 'adelay=333|333,apad=pad_dur=1,volume=0.4']]) {
      assert.equal((await openFrost(through(alice.frostWav, name, ...args), password)).address, alice.person.address, args.join(' '));
    }
    assert.equal((await openSpend(through(alice.spendWav, 's.opus', '-b:a', '48k'), spendPassword, alice.person)).belongs, true);
  } finally { rmSync(dir, { recursive: true }); }
});

test('a name can be taken once, by one identity, and looked up', async () => {
  assert.equal((await get('/api/names/alice')).status, 404);
  const [status, made] = await post(alice.person.request('claim', 'alice'));
  assert.deepEqual([status, made.url], [201, 'https://names.example/alice']);
  const found = await (await get('/api/names/alice')).json();
  assert.deepEqual([found.address, found.fotrId, found.onChain], [alice.person.address, alice.person.fotrId, false]);
  assert.deepEqual(found.aliases, ['alice.frostchain', 'alice.qoin.me', 'alice.frost.me']);
  assert.deepEqual((await post(bob.person.request('claim', 'alice'))).map((x) => x.error ?? x), [409, 'taken']);
  const [again, why] = await post(alice.person.request('claim', 'alice2', Date.now() + 5));
  assert.deepEqual([again, why.error, why.name], [409, 'already_named', 'alice']);
});

test('forged, altered, replayed and badly timed requests are refused', async () => {
  const good = alice.person.request('claim', 'alice');
  assert.equal((await post({ ...good, name: 'mallory' }))[1].error, 'bad_signature');
  assert.equal((await post({ ...good, address: bob.person.address }))[1].error, 'bad_address');
  assert.equal((await post({ ...good, signingKey: bob.person.request('claim', 'x').signingKey }))[1].error, 'bad_address');
  assert.equal((await post({ ...good, address: vectors.wownero }))[1].error, 'bad_address');
  assert.equal((await post(alice.person.request('claim', 'alice', Date.now() - 3_600_000)))[1].error, 'wrong_clock');
  assert.equal((await post(alice.person.request('claim', 'support')))[1].error, 'reserved');
  assert.equal((await post(null))[1].error, 'bad_request');
  assert.equal((await post(good))[0], 201);
  assert.equal((await post(good))[1].error, 'stale');
});

test('taking a page down hides it, keeps the name, and can’t be undone by a replay', async () => {
  const claim = alice.person.request('claim', 'alice', Date.now() - 1000);
  await post(claim);
  assert.equal((await post(alice.person.request('release', 'alice')))[0], 200);
  assert.equal((await get('/api/names/alice')).status, 410);
  assert.doesNotMatch(await (await get('/alice')).text(), new RegExp(alice.person.address));
  assert.equal((await post(claim))[1].error, 'stale');
  assert.equal((await post(bob.person.request('claim', 'alice')))[1].error, 'taken');
  assert.equal((await post(alice.person.request('claim', 'alice', Date.now() + 5)))[0], 200);
  assert.equal((await get('/alice')).status, 200);
});

test('one visitor can’t try forever', async () => {
  for (let i = 0; i < 20; i++) await post(bob.person.request('release', 'bob'));
  assert.equal((await post(bob.person.request('claim', 'bob')))[0], 429);
  ip = '192.0.2.2';
  assert.equal((await post(bob.person.request('claim', 'bob')))[0], 201);
});

test('pages work on every address, with amounts', async () => {
  await post(alice.person.request('claim', 'alice'));
  for (const [path, host] of [['/alice', 'names.example'], ['/', 'alice.qoin.me'], ['/', 'alice.frost.me'], ['/alice.frostchain', 'names.example']]) {
    const page = await (await get(path, host)).text();
    assert.ok(page.includes(alice.person.address) && page.includes(alice.person.wownero) && page.includes(alice.person.fotrId), host + path);
  }
  assert.match(await (await get('/12.5', 'alice.qoin.me')).text(), /12\.5 QOIN/);
  assert.equal((await get('/alice/<b>')).status, 404);
  assert.equal((await get('/alice/1e9')).status, 404);
  assert.match(await (await get('/nobody')).text(), /Nobody has this name yet/);
  assert.match(await (await get('/')).text(), /maker/);
  assert.match((await get('/alice')).headers.get('content-security-policy'), /script-src 'self'/);
});

test('the backup zip opens in another program, and only with its password', async () => {
  const files = [{ name: 'á.wallet.opus', bytes: crypto.getRandomValues(new Uint8Array(1000)) }, { name: 'a.spend.opus', bytes: new Uint8Array(16) }];
  const zip = await pack(files, 'right');
  assert.deepEqual(await unpack(zip, 'right'), files);
  await assert.rejects(unpack(zip, 'wrong'), /damaged/);
  const bent = zip.slice(); bent[200] ^= 1;
  await assert.rejects(unpack(bent, 'right'), /damaged/);
  await assert.rejects(unpack(zip.slice(0, 500), 'right'), /damaged/);
});

test('a backup password goes only to the Google account that made it, and is gone once replaced', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let claims, scope = 'openid https://www.googleapis.com/auth/drive.file', asked;
  globalThis.fetch = async (url, { body }) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token'); asked = body;
    return Response.json({ access_token: 'access', scope, id_token: 'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.x' });
  };
  const call = async (action, body) => {
    const reply = await worker.fetch(new Request('https://names.example/api/backup/' + action, { method: 'POST', body: JSON.stringify(body) }), env);
    if (reply.ok) assert.equal(reply.headers.get('access-control-allow-origin'), null);
    return [reply.status, await reply.json()];
  };
  const signIn = async (sub, more) => { claims = { sub, aud: 'client', iss: 'https://accounts.google.com', ...more }; return call('session', { code: 'code', verifier: 'v'.repeat(43) }); };

  const [, a] = await signIn('1'), [, b] = await signIn('2');
  assert.deepEqual([asked.get('redirect_uri'), asked.get('code_verifier')], ['https://names.example/_/google', 'v'.repeat(43)]);
  const [made, first] = await call('new', { session: a.session });
  assert.deepEqual([made, first.key.length], [201, 43]);
  assert.deepEqual(await call('open', { session: a.session, id: first.id }), [200, { key: first.key }]);
  assert.equal((await call('open', { session: b.session, id: first.id }))[1].error, 'no_key');
  await call('forget', { session: b.session, ids: [first.id] });
  assert.equal((await call('open', { session: (await signIn('1'))[1].session, id: first.id }))[0], 200);
  const [, second] = await call('new', { session: a.session });
  assert.notEqual(second.key, first.key);
  await call('forget', { session: a.session, ids: [first.id] });
  assert.equal((await call('open', { session: a.session, id: first.id }))[1].error, 'no_key');
  assert.equal((await call('open', { session: a.session, id: second.id }))[0], 200);

  const stored = await env.DB.prepare('SELECT * FROM backups').first();
  assert.ok(!JSON.stringify(stored).includes(second.key));
  for (const session of [undefined, '', 'a.b', a.session.slice(0, -2) + 'AA', b.session.split('.')[0] + '.' + a.session.split('.')[1]]) assert.equal((await call('new', { session }))[1].error, 'signed_out');
  assert.equal((await signIn('1', { aud: 'someone else' }))[1].error, 'google_refused');
  scope = 'openid';
  assert.equal((await signIn('1'))[1].error, 'no_drive');
  assert.equal((await (await get('/api/backup')).json()).clientId, 'client');
  delete env.GOOGLE_CLIENT_SECRET;
  assert.equal((await (await get('/api/backup')).json()).clientId, null);
  assert.equal((await call('new', { session: a.session }))[0], 503);
});
