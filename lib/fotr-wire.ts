// Candidate profile labels (not negotiation or authentication).
// Keep the canonical cross-stack fixtures under test-vectors/fotr-wire-v2.tsv.
export type WireProfile =
  | "fotr2-session"
  | "frozen-lsg1"
  | "frozen-ice1"
  | "fotr1-key-container"
  | "unknown";

function starts(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((v, i) => bytes[i] === v);
}

/** Header discriminator only. Never decrypt/route solely from its result.
 * RIFF/WAVE, Ogg, FLAC and other carriers require explicit decoders. */
export function identifyWireProfile(bytes: Uint8Array): WireProfile {
  if (starts(bytes, [0x46, 0x4f, 0x54, 0x32])) return "fotr2-session";
  if (starts(bytes, [0x4c, 0x53, 0x47, 0x31])) return "frozen-lsg1";
  if (starts(bytes, [0x49, 0x43, 0x45, 1, 1])) return "frozen-ice1";
  if (starts(bytes, [0x46, 0x4f, 0x54, 0x52, 1, 1, 1])) return "fotr1-key-container";
  return "unknown";
}
