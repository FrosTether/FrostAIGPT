// Opens a Frost file made on Android with the website's reader. Arguments: raw 48 kHz float samples, password, name.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openFrost } from '../../server/frostchain-names/soundkey.js';

const [path, password, name] = process.argv.slice(2);
const raw = readFileSync(path);
const samples = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
const opened = await openFrost(samples, password);
assert.equal(opened.name, name);
assert.match(opened.fotrId, /^FR-/);
console.log('A file saved on Android opens with the website reader.');
