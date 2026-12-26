// Writes the two setup files the page makes, for a throwaway wallet from the shared vectors, so that the real
// wownero-wallet-cli can load them. Arguments: an empty directory. Prints the address both must give.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unhex } from './address.js';
import { wowneroKeys } from './soundkey.js';
import { wowneroJson } from './wallet.js';

const [dir] = process.argv.slice(2);
const { wowneroKeys: vectors } = JSON.parse(readFileSync(new URL('./address-vectors.json', import.meta.url), 'utf8'));
const { address, spend, view } = wowneroKeys(unhex(vectors[2].spend));
const person = { wownero: address, wallet: { made: Date.UTC(2026, 11, 26), viewKey: view } };
writeFileSync(join(dir, 'watch.json'), wowneroJson('check', person));
writeFileSync(join(dir, 'full.json'), wowneroJson('check', person, spend));
writeFileSync(join(dir, 'keys'), `${spend}\n${view}\n`);
console.log(address);
