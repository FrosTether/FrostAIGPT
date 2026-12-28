import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { identifyWireProfile } from "../lib/fotr-wire.ts";
import { encodeWave, decodeWave, unlockKey, lockKey, SoundKeyError, hex } from "../lib/fotr.ts";

test("33 shared wire profile vectors: candidate labels, recipient codec rejects foreign and unauthenticated frames", async () => {
  const fixture = readFileSync(new URL("../test-vectors/fotr-wire-v2.tsv", import.meta.url), "utf8");
  let count = 0;
  for (const line of fixture.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const row = line.split("\t");
    assert.equal(row.length, 6);
    const bytes = Uint8Array.from(Buffer.from(row[5] === "-" ? "" : row[5], "hex"));
    assert.equal(identifyWireProfile(bytes), row[1], row[0]);
    // Header matches alone never authenticate a key packet. None of the
    // synthetic public fixtures contain a valid AES-GCM tag.
    await assert.rejects(unlockKey(bytes, "wire-test-only"), SoundKeyError, row[0]);
    count++;
  }
  assert.equal(count, 33);

  const secret = new Uint8Array([1, 3, 3, 7]); // test-only body
  const packet = await lockKey(secret, "wire-test-only", 100_000);
  assert.equal(identifyWireProfile(packet), "fotr1-key-container");
  assert.deepEqual(await unlockKey(packet, "wire-test-only"), secret);
  assert.equal(identifyWireProfile(new Uint8Array(encodeWave(packet))), "unknown");
});

test("RIFF parser rejects dishonest chunk lengths, trailing truncation, duplicates and mislabelled PCM", () => {
  const body = new Uint8Array([0x46, 0x4f, 0x54, 0x52, 1, 1, 1]);
  const wav = encodeWave(body);
  const badRiff = wav.slice(0);
  new DataView(badRiff).setUint32(4, badRiff.byteLength, true);
  assert.throws(() => decodeWave(badRiff), SoundKeyError);
  const badData = wav.slice(0);
  new DataView(badData).setUint32(40, badData.byteLength + 1024, true);
  assert.throws(() => decodeWave(badData), SoundKeyError);
  const badRate = wav.slice(0);
  new DataView(badRate).setUint32(28, 48000, true);
  assert.throws(() => decodeWave(badRate), SoundKeyError);
  const badAlign = wav.slice(0);
  new DataView(badAlign).setUint16(32, 1, true);
  assert.throws(() => decodeWave(badAlign), SoundKeyError);

  const join = (a: Uint8Array, b: Uint8Array): ArrayBuffer => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a); out.set(b, a.length);
    new DataView(out.buffer).setUint32(4, out.length - 8, true);
    return out.buffer;
  };
  const malformedTail = join(new Uint8Array(wav), new Uint8Array([0, 1, 2]));
  assert.throws(() => decodeWave(malformedTail), SoundKeyError);

  const duplicateData = join(new Uint8Array(wav), new Uint8Array(wav).slice(36));
  assert.throws(() => decodeWave(duplicateData), SoundKeyError);
  const duplicateFmt = join(new Uint8Array(wav), new Uint8Array(wav).slice(12, 36));
  assert.throws(() => decodeWave(duplicateFmt), SoundKeyError);

  // Valid ancillary (odd size + pad) chunks remain supported after the data
  // and before the data, without altering existing waveform samples.
  const other = new Uint8Array([0x4a, 0x55, 0x4e, 0x4b, 3, 0, 0, 0, 1, 2, 3, 0]);
  assert.equal(hex(decodeWave(join(new Uint8Array(wav), other))), hex(body));
  const inserted = new Uint8Array(wav.byteLength + other.length);
  inserted.set(new Uint8Array(wav).slice(0, 36));
  inserted.set(other, 36);
  inserted.set(new Uint8Array(wav).slice(36), 36 + other.length);
  new DataView(inserted.buffer).setUint32(4, inserted.length - 8, true);
  assert.equal(hex(decodeWave(inserted.buffer)), hex(body));
});
