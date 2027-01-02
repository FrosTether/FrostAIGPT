// Test sounds. FrostNoise is a line-for-line port of frost-qore's Rust generator.
export function frostNoise(seed: number, n: number): Int16Array {
  const M = (1n << 64n) - 1n, out = new Int16Array(n), rows = new Int32Array(12);
  let rng = BigInt("0x" + seed.toString(16).padStart(2, "0").repeat(8)), brown = 0;
  const white = () => {
    rng = (rng + 0x9e3779b97f4a7c15n) & M;
    let z = rng;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M;
    z ^= z >> 31n;
    return Number(BigInt.asIntN(16, z >> 48n));
  };
  for (let i = 0; i < 12; i++) rows[i] = white();
  for (let i = 0; i < n; i++) {
    const row = 31 - Math.clz32((i + 1) & -(i + 1));
    if (row < 12) rows[row] = white();
    const pink = Math.trunc((rows.reduce((a, b) => a + b, 0) + white()) / 4);
    brown += Math.trunc((white() - brown) / 64);
    out[i] = Math.max(-2048, Math.min(2048, Math.trunc((pink + 4 * brown) / 16)));
  }
  return out;
}
export function wav(channels: ArrayLike<number>[], rate = 48000): ArrayBuffer {
  const n = channels[0].length, c = channels.length, b = new ArrayBuffer(44 + n * c * 2), v = new DataView(b);
  const tag = (o: number, s: string) => [...s].forEach((x, i) => v.setUint8(o + i, x.charCodeAt(0)));
  tag(0, "RIFF"); v.setUint32(4, 36 + n * c * 2, true); tag(8, "WAVEfmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, c, true); v.setUint32(24, rate, true); v.setUint32(28, rate * c * 2, true);
  v.setUint16(32, c * 2, true); v.setUint16(34, 16, true); tag(36, "data"); v.setUint32(40, n * c * 2, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < c; k++) v.setInt16(44 + (i * c + k) * 2, Math.max(-32768, Math.min(32767, Math.round(channels[k][i]))), true);
  return b;
}
