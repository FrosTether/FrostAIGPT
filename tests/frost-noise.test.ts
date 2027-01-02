import test from "node:test";
import assert from "node:assert/strict";
import { analyse, describe, readWav } from "../src/client/frost-noise.ts";
import { frostNoise, wav } from "./frost-noise-sounds.ts";

const N = 48000 * 5, noise = frostNoise(9, N);
const tone = (hz: number, amp: number) => Float64Array.from({ length: N }, (_, i) => amp * Math.sin(2 * Math.PI * hz * i / 48000));
const mix = (...x: ArrayLike<number>[]) => Float64Array.from({ length: N }, (_, i) => x.reduce((s, y) => s + y[i], 0));
const check = (...ears: ArrayLike<number>[]) => analyse(readWav(wav(ears)));
// A fixed random source, so the test can't change from run to run.
let s = 7; const rnd = () => ((s = Math.imul(s, 1103515245) + 12345 >>> 0) >>> 8) / 2 ** 23 - 1;

test("finds FrostNoise alone, quiet, and under tones", async () => {
  assert.equal((await check(noise)).verdict, "frostnoise");
  assert.equal((await check(noise.map(x => x / 8))).verdict, "frostnoise");
  const r = await check(mix(noise, tone(528, 18000)), mix(noise, tone(535.83, 18000)));
  assert.equal(r.verdict, "frostnoise");
  assert.deepEqual([r.solfeggio, r.offsets], [[528], [7.83]]);
});
test("names golden pairs", async () => {
  const r = await check(mix(noise, tone(396, 9000), tone(639, 9000)));
  assert.deepEqual(r.golden, [[396, 639]]);
  assert.match(describe(r).lines.join(" "), /1\.614/);
});
test("other sounds are not called FrostNoise", async () => {
  const white = Float64Array.from({ length: N }, () => rnd() * 1500);
  let b = 0; const brown = white.map(x => b = b * 0.998 + x * 0.06);
  // Paul Kellet's pink noise filter.
  const p = [0, 0, 0, 0, 0, 0, 0], pink = white.map(x => {
    const w = x / 5;
    p[0] = .99886 * p[0] + w * .0555179; p[1] = .99332 * p[1] + w * .0750759; p[2] = .969 * p[2] + w * .153852;
    p[3] = .8665 * p[3] + w * .3104856; p[4] = .55 * p[4] + w * .5329522; p[5] = -.7616 * p[5] - w * .016898;
    const o = p.reduce((a, c) => a + c) + w * .5362; p[6] = w * .115926; return o;
  });
  assert.equal((await check(white)).verdict, "other-noise");
  assert.equal((await check(brown)).verdict, "other-noise");
  assert.equal((await check(pink)).verdict, "close");
  assert.equal((await check(tone(528, 24000))).verdict, "tone-only");
  assert.equal((await check(new Float64Array(N))).verdict, "silent");
  assert.equal((await check(noise.subarray(0, 9000))).verdict, "short");
});
test("bad files get a clear message", () => {
  assert.throws(() => readWav(new ArrayBuffer(10)), /isn't a WAV/);
  assert.throws(() => readWav(wav([noise]).slice(0, 44 - 8)), /isn't a WAV|no sound/);
});
