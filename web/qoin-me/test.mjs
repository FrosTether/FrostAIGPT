import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as S from './mqoin/sine4.js';
import * as M from './master.js';
const seed7 = new Uint8Array(32).fill(7);
test('test vectors match mQoin and Frosted', () => {
  assert.equal(M.servicesFor(seed7).qoinAddress, 'f53555218a42f622aed4c128ec16acc3f863233f8bf8744433cff1d1cb568f90');
  assert.equal(M.fotrId(seed7), 'FR-YXSH-TN26');
});
test('labels give unrelated keys', () => {
  const a = M.derive(seed7, 'frosted.identity'), b = M.derive(seed7, 'libregpt.login');
  assert.notDeepEqual(a, b);
});
test('make, save, read back, unlock', async () => {
  const seed = S.newSeed(), phrase = S.newPhrase();
  const body = await S.lockSeed(seed, phrase, 4);
  const wav = S.toWav(S.render('key', body));
  assert.equal(wav.length, 44 + 192000 * 4);
  const { samples, rate } = S.fromWav(wav);
  const back = await S.unlockSeed(S.decode('key', samples, rate), phrase);
  assert.deepEqual(back, seed);
  assert.equal(M.fotrId(back), M.fotrId(seed));
});
import * as B from './backup.js';
test('backup file: password opens it, wrong password and edits are refused', async () => {
  const seed = S.newSeed(), phrase = S.newPhrase();
  const body = await S.lockSeed(seed, phrase, 1);
  const file = await B.seal({ phrase, body, seed }, 'correct horse battery');
  assert.ok(!file.includes(phrase.split(' ')[0] + ' '));
  const back = await B.open(file, 'correct horse battery');
  assert.deepEqual(back.seed, seed); assert.equal(back.phrase, phrase); assert.deepEqual(back.body, body);
  await assert.rejects(B.open(file, 'wrong horse battery'), /does not open/);
  const doc = JSON.parse(file); doc.address = doc.address.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'));
  await assert.rejects(B.open(JSON.stringify(doc), 'correct horse battery'), /does not open/);
  await assert.rejects(B.seal({ phrase, body, seed }, 'short'), /12 characters/);
});
