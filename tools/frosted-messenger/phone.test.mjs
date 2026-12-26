import test from 'node:test';
import assert from 'node:assert/strict';
import { directory, normalizeNumber } from '../../assets/frosted/phone.js';

const address = 'ab'.repeat(32);
/** Stands in for the native side: answers each request later, like the real one. */
function native(answer) {
  const asked = [];
  globalThis.window = { FrozenRooms: { directory(id, ...request) { asked.push(request); setTimeout(() => globalThis.answered(id, ...answer(...request))); } } };
  return asked;
}

test('numbers are read the way people type them', () => {
  assert.equal(normalizeNumber('(202) 555-0123'), '+12025550123');
  assert.equal(normalizeNumber('+44 20 7946 0958'), '+442079460958');
  for (const bad of ['', '555-0123', '2025550123x', '020 7946 0958']) assert.equal(normalizeNumber(bad), '', bad);
});

test('registering and finding someone use the Qore address', async () => {
  const asked = native((method, path) => path === '/v1/start' ? [200, '{"session":"s","resendAfter":60}'] : [200, JSON.stringify({ address: address + '@qore', device: 'd' })]);
  await directory.start('+12025550123', address);
  assert.deepEqual(JSON.parse(asked[0][2]), { number: '+12025550123', address: address + '@qore' });
  assert.deepEqual(await directory.lookup('+12025550123', 'tok'), { address, device: 'd' });
  assert.equal(asked[1][3], 'tok');
});

test('trouble is explained and never mistaken for an answer', async () => {
  native(() => [200, '{"address":"old@chat.example","device":"d"}']);
  await assert.rejects(directory.lookup('+12025550123', 't'), { code: 'old_app' });
  native(() => [404, '{"error":"not_found"}']);
  await assert.rejects(directory.lookup('+12025550123', 't'), /Nobody has registered/);
  for (const broken of [[0, ''], [200, '<html>'], [200, '{}']]) {
    native(() => broken);
    await assert.rejects(directory.start('+12025550123', address), { code: 'unreachable' });
    assert.equal(await directory.ready(), false);
  }
  native(() => [204, '']);
  await directory.remove('t');
});
