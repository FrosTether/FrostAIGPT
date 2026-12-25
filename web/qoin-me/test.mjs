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
