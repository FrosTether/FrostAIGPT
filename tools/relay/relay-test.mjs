// Starts a real relay and runs the app's Java relay code against it: node relay-test.mjs <java classpath>
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { options, roomKeys } from '../../server/relay/testing.mjs';
import { Miniflare } from '../../server/relay/node_modules/miniflare/dist/src/index.js';

const relay = new Miniflare(options({}, {}, { host: '127.0.0.1', port: 0 }));
try {
  const url = await relay.ready;
  const { stdout } = await promisify(execFile)('java', ['-Dhttp.proxyHost=', '-Dhttps.proxyHost=', '-cp', process.argv[2], 'RelayTest', url.href], { timeout: 90_000 });
  const [, id, proof] = /^vector (\S+) (\S+)$/m.exec(stdout);
  assert.deepEqual({ id, proof }, roomKeys(Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'), '4821'));
  console.log(stdout.trim().split('\n').at(-1));
} finally { await relay.dispose(); }
