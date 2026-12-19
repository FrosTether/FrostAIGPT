import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeWave, decodeWave, lockKey, unlockKey, createSoundKey, openSoundKey, challengeMessage, sign, verify, b64, hex,
  SoundKeyError, SAMPLES_PER_BIT,
} from "../lib/fotr.ts";

const ITER = 100_000; // the minimum, to keep tests quick; the site uses 600,000

test("waveform is byte-for-byte the fOTR v0.1.0 format and round-trips", () => {
  const bytes = crypto.getRandomValues(new Uint8Array(40));
  const wav = encodeWave(bytes);
  const v = new DataView(wav);
  assert.equal(wav.byteLength, 44 + bytes.length * 8 * SAMPLES_PER_BIT * 2);
  assert.equal(v.getUint32(24, true), 48000);
  assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint16(34, true), 16);
  // Same sample formula as the demo at fotr.finux.tech: 16000*sin(i*pi/24)*(bit?-1:1), MSB first.
  for (let j = 0; j < 16; j++) {
    const bit = (bytes[j >> 3] >> (7 - (j % 8))) & 1;
    for (let i = 0; i < 48; i++) assert.equal(v.getInt16(44 + 2 * (j * 48 + i), true), Math.round(16000 * Math.sin((i * Math.PI) / 24) * (bit ? -1 : 1)) + 0);
  }
  assert.equal(hex(decodeWave(wav)), hex(bytes));
});

test("decoder rejects damaged, re-recorded and foreign audio", () => {
  const wav = encodeWave(crypto.getRandomValues(new Uint8Array(20)));
  assert.throws(() => decodeWave(wav.slice(0, wav.byteLength - 100)), SoundKeyError); // cut short
  const quiet = wav.slice(0);
  const v = new DataView(quiet);
  for (let p = 44; p < quiet.byteLength; p += 2) v.setInt16(p, Math.round(v.getInt16(p, true) / 10), true);
  assert.throws(() => decodeWave(quiet), SoundKeyError); // too weak to trust (re-recorded)
  const other = wav.slice(0);
  new DataView(other).setUint32(24, 44100, true);
  assert.throws(() => decodeWave(other), SoundKeyError); // wrong format
  assert.throws(() => decodeWave(new TextEncoder().encode("not a wav file at all, just text........").buffer), SoundKeyError);
});

test("passphrase lock: right passphrase opens, wrong passphrase and any tampering fail", async () => {
  const secret = crypto.getRandomValues(new Uint8Array(138));
  const packet = await lockKey(secret, "correct horse battery", ITER);
  assert.equal(hex(await unlockKey(packet, "correct horse battery")), hex(secret));
  await assert.rejects(unlockKey(packet, "wrong horse battery"), SoundKeyError);
  for (const i of [8, 12, 30, packet.length - 1]) { // iterations, salt, nonce, tag
    const t = packet.slice(); t[i] ^= 1;
    await assert.rejects(unlockKey(t, "correct horse battery"), SoundKeyError);
  }
  await assert.rejects(lockKey(secret, "x", 1000), SoundKeyError); // too few iterations refused
});

test("sound key: same WAV + passphrase gives the same identity on any device", async () => {
  const made = await createSoundKey("a long enough passphrase", ITER);
  assert.match(made.userId, /^fk_[0-9a-f]{40}$/);
  const again = await openSoundKey(made.wav, "a long enough passphrase");
  assert.equal(again.userId, made.userId);
  assert.equal(b64(again.publicKeySpki), b64(made.publicKeySpki));
  await assert.rejects(openSoundKey(made.wav, "a long enough passphrasE"), SoundKeyError);
  // The private key can't be pulled back out of the unlocked identity.
  await assert.rejects(crypto.subtle.exportKey("pkcs8", again.signingKey));
});

test("challenge signatures verify only for the same purpose, challenge and host", async () => {
  const id = await createSoundKey("a long enough passphrase", ITER);
  const pk = b64(id.publicKeySpki);
  const msg = challengeMessage("login", "c1", "n1", "frozengpt.finux.tech");
  const sig = await sign(id.signingKey, msg);
  assert.equal(await verify(pk, sig, msg), true);
  assert.equal(await verify(pk, sig, challengeMessage("login", "c1", "n1", "evil.example")), false);
  assert.equal(await verify(pk, sig, challengeMessage("register", "c1", "n1", "frozengpt.finux.tech")), false);
  assert.equal(await verify(pk, sig, challengeMessage("login", "c2", "n1", "frozengpt.finux.tech")), false);
  const other = await createSoundKey("another long passphrase", ITER);
  assert.equal(await verify(b64(other.publicKeySpki), sig, msg), false);
  assert.equal(await verify(pk, "AAAA", msg), false);
});
