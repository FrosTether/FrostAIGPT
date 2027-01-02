// Reads a WAV and says whether its noise has FrostNoise's spectrum. Runs on the device:
// the sound is never uploaded. FrostNoise is the pink + brown texture defined in frost-qore
// (crates/qoin-consensus/src/lib.rs, mod resonance). PROFILE is that generator's measured
// shape; tests/frost-noise.test.ts rebuilds the generator and checks it still fits.
export const SOLFEGGIO = [174, 285, 396, 417, 528, 639, 741, 852, 963];
export const OFFSETS = [4, 7.83, 10.1, 11.11];
export const PHI = (1 + Math.sqrt(5)) / 2;
const SIZE = 16384, MAX_WINDOWS = 120;
// Third-octave centres from 125 Hz. Lower bands hold too few bins to ignore the tones in them.
const BANDS = Array.from({ length: 22 }, (_, i) => 125 * 2 ** (i / 3));
/** FrostNoise's level in each band, in dB, relative to its own average. */
export const PROFILE: number[] = [11.9, 10.9, 9.4, 8.5, 7.3, 6.1, 5, 3.9, 2.6, 1.6, 0.4, -0.9, -1.6, -2.9, -4.1, -4.8, -6.2, -7.5, -8.1, -9.5, -10.8, -11.2];
/** Mean difference in dB. Real FrostNoise measures 0.1 to 0.25 and plain pink noise about 0.7. */
export const MATCH = 0.4, CLOSE = 1.5;

export type Sound = { rate: number; channels: Float32Array[] };
export type Report = {
  verdict: "frostnoise" | "close" | "other-noise" | "tone-only" | "silent" | "short";
  /** Mean difference from FrostNoise's shape in dB. Null when there is no noise to compare. */
  distance: number | null; noiseDb: number | null;
  tones: number[]; solfeggio: number[]; offsets: number[]; golden: [number, number][];
  seconds: number; spectrum: { hz: number; db: number }[];
};

export function readWav(buf: ArrayBuffer): Sound {
  const v = new DataView(buf), tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (buf.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("That isn't a WAV file.");
  let fmt = 0, ch = 0, rate = 0, bits = 0;
  for (let o = 12; o + 8 <= buf.byteLength;) {
    const id = tag(o), size = v.getUint32(o + 4, true), at = o + 8;
    if (id === "fmt " && at + 16 <= buf.byteLength) {
      fmt = v.getUint16(at, true); ch = v.getUint16(at + 2, true); rate = v.getUint32(at + 4, true); bits = v.getUint16(at + 14, true);
      if (fmt === 0xfffe && size >= 26 && at + 26 <= buf.byteLength) fmt = v.getUint16(at + 24, true);
    } else if (id === "data") {
      const ok = (fmt === 1 && [8, 16, 24, 32].includes(bits)) || (fmt === 3 && bits === 32);
      if (!ok || ch < 1 || ch > 8 || rate < 4000 || rate > 384000) throw new Error("This kind of WAV isn't supported. Save it as 16-bit PCM.");
      const step = bits / 8, frames = Math.floor(Math.min(size, buf.byteLength - at) / (step * ch));
      // Two ears are enough: the binaural offset sits between left and right.
      const channels = Array.from({ length: Math.min(ch, 2) }, () => new Float32Array(frames));
      for (let c = 0; c < channels.length; c++) for (let i = 0; i < frames; i++) {
        const p = at + (i * ch + c) * step;
        channels[c][i] = fmt === 3 ? v.getFloat32(p, true) || 0
          : bits === 16 ? v.getInt16(p, true) / 32768
          : bits === 8 ? (v.getUint8(p) - 128) / 128
          : bits === 24 ? (v.getUint8(p) | v.getUint8(p + 1) << 8 | v.getInt8(p + 2) << 16) / 8388608
          : v.getInt32(p, true) / 2147483648;
      }
      return { rate, channels };
    }
    o = at + size + (size & 1);
  }
  throw new Error("This WAV has no sound in it.");
}

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, a = -2 * Math.PI / len;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos(a * k), wi = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const j = i + half, xr = re[j] * wr - im[j] * wi, xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr; im[j] = im[i] - xi; re[i] += xr; im[i] += xi;
      }
    }
  }
}
// Blackman-Harris keeps loud tones from leaking into the quiet noise beside them.
const taper = (n: number) => Float64Array.from({ length: n }, (_, i) => {
  const x = 2 * Math.PI * i / n;
  return 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x);
});
/** One-sided power per hertz of one window. */
function power(x: Float32Array, start: number, win: Float64Array, rate: number) {
  const n = win.length, re = new Float64Array(n), im = new Float64Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) { re[i] = x[start + i] * win[i]; energy += win[i] * win[i]; }
  fft(re, im);
  const out = new Float64Array(n / 2);
  for (let i = 1; i < n / 2; i++) out[i] = 2 * (re[i] * re[i] + im[i] * im[i]) / (energy * rate);
  return out;
}
const median = (a: number[]) => { a.sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const db = (p: number) => 10 * Math.log10(Math.max(p, 1e-30));

/** Strong narrow peaks in one window, strongest first, to a fraction of a bin. */
function peaks(p: Float64Array, binHz: number) {
  const from = Math.max(3, Math.ceil(30 / binHz)), to = Math.min(p.length - 3, Math.floor(5000 / binHz));
  let top = 0;
  for (let i = from; i < to; i++) top = Math.max(top, p[i]);
  const found: { hz: number; p: number }[] = [];
  for (let i = from; i < to; i++) {
    if (p[i] < top / 1000 || p[i] < p[i - 1] || p[i] <= p[i + 1]) continue;
    const near: number[] = [];
    for (let k = 12; k <= 40; k++) { if (i - k > 0) near.push(p[i - k]); if (i + k < p.length) near.push(p[i + k]); }
    if (p[i] < 300 * median(near)) continue;
    const a = db(p[i - 1]), b = db(p[i]), c = db(p[i + 1]);
    found.push({ hz: (i + (a - c) / (2 * (a - 2 * b + c) || 1)) * binHz, p: p[i] });
  }
  return found.sort((a, b) => b.p - a.p).slice(0, 6);
}

/** Pause between windows with `breathe` so a phone screen stays responsive. */
export async function analyse({ rate, channels }: Sound, breathe: () => Promise<void> = async () => {}): Promise<Report> {
  const left = channels[0], right = channels[1] ?? left, seconds = left.length / rate;
  const report: Report = { verdict: "short", distance: null, noiseDb: null, tones: [], solfeggio: [], offsets: [], golden: [], seconds, spectrum: [] };
  if (left.length < SIZE * 4) return report;
  const win = taper(SIZE), count = Math.min(MAX_WINDOWS, Math.floor((left.length - SIZE) / (SIZE / 2)) + 1);
  const at = (k: number) => Math.floor(k * (left.length - SIZE) / (count - 1));
  const frames: Float64Array[] = [], binHz = rate / SIZE;
  const seen = new Map<number, number>(), beats = new Map<number, number>();
  for (let k = 0; k < count; k++) {
    const l = power(left, at(k), win, rate);
    frames.push(l);
    const pl = peaks(l, binHz), pr = right === left ? pl : peaks(power(right, at(k), win, rate), binHz);
    for (const { hz } of pl) {
      const known = [...seen.keys()].find(x => Math.abs(x - hz) < 2);
      seen.set(known ?? hz, (seen.get(known ?? hz) ?? 0) + 1);
    }
    for (const { hz } of pl) for (const r of pr) {
      const o = OFFSETS.find(x => Math.abs(r.hz - hz - x) < 0.35);
      if (o) beats.set(o, (beats.get(o) ?? 0) + 1);
    }
    if (k % 8 === 7) await breathe();
  }
  // A real tone lasts. One window of a click or a tone change does not count.
  const lasting = (m: Map<number, number>) => [...m].filter(([, n]) => n >= Math.max(2, count * 0.04)).map(([x]) => x).sort((a, b) => a - b);
  report.tones = lasting(seen).map(x => Math.round(x * 10) / 10);
  report.offsets = lasting(beats);
  report.solfeggio = SOLFEGGIO.filter(s => report.tones.some(t => Math.abs(t - s) < 1.5));
  report.golden = report.tones.flatMap(a => report.tones.filter(b => b > a && Math.abs(b / a / PHI - 1) < 0.005).map(b => [a, b] as [number, number]));

  // The median over time, then over each band, steps past tones and clicks and leaves the noise.
  const bands = BANDS.filter(f => f * 2 ** (1 / 6) < rate * 0.42);
  let total = 0;
  const level = bands.map(f => {
    const lo = Math.ceil(f / 2 ** (1 / 6) / binHz), hi = Math.floor(f * 2 ** (1 / 6) / binHz), bins: number[] = [];
    for (let i = lo; i <= hi; i++) bins.push(median(frames.map(p => p[i])));
    const m = median(bins);
    total += m * (hi - lo + 1) * binHz;
    return db(m);
  });
  report.spectrum = bands.map((hz, i) => ({ hz, db: level[i] }));
  report.noiseDb = Math.round(db(total) * 10) / 10;
  // Below about -75 dB there is only rounding left by the file format.
  if (report.noiseDb < -75) { report.verdict = report.tones.length ? "tone-only" : "silent"; return report; }
  const want = PROFILE.slice(0, bands.length), shift = mean(level) - mean(want);
  report.distance = Math.round(mean(level.map((x, i) => Math.abs(x - want[i] - shift))) * 100) / 100;
  report.verdict = report.distance <= MATCH ? "frostnoise" : report.distance <= CLOSE ? "close" : "other-noise";
  return report;
}

/** DINO's answer in plain words: a headline, then what it heard. */
export function describe(r: Report): { title: string; lines: string[] } {
  const hz = (a: number[]) => a.join(", ") + " Hz", lines: string[] = [];
  const title = { frostnoise: "Yes, this matches FrostNoise", close: "Close, but not a FrostNoise match", "other-noise": "Not FrostNoise",
    "tone-only": "Pure tone, no FrostNoise in it", silent: "This WAV is silent", short: "Too short to check" }[r.verdict];
  if (r.verdict === "short") lines.push("Use a WAV that is at least 4 seconds long.");
  if (r.verdict === "close") lines.push("Pink noise and speaker recordings of FrostNoise both land here. Check the original file if you have it.");
  if (r.distance !== null) lines.push(`Its spectrum is ${r.distance} dB away from FrostNoise. A match is ${MATCH} dB or less.`);
  if (r.tones.length) lines.push("Tones: " + hz(r.tones) + ".");
  if (r.solfeggio.length) lines.push("Solfeggio tones: " + hz(r.solfeggio) + ".");
  if (r.offsets.length) lines.push("Binaural offset: " + hz(r.offsets) + ".");
  for (const [a, b] of r.golden) lines.push(`Golden pair: ${a} and ${b} Hz, a ratio of ${(b / a).toFixed(3)}.`);
  if (r.verdict === "frostnoise") lines.push("This compares sound only. It doesn't prove who made the file or that it came from the chain.");
  return { title, lines };
}
