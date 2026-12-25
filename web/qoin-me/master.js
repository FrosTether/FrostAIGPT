// Finux master key: the seed inside a SINE4 v3 key sound (see KEY-FORMAT.md).
// Every Finux service makes its own key from the seed with
//   HKDF-SHA256(ikm = seed, salt = "FROSTED_MASTER_V1", info = <service label>)
// so a key leaked from one service tells nothing about the seed or the others.
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { walletFromSeed } from './mqoin/sine4.js';

export const SALT = 'FROSTED_MASTER_V1';
export const LABELS = {
  identity: 'frosted.identity', // Frosted + Frosted SMS fOTR identity (Curve25519)
  qoinName: 'qoin.me.name',     // reserved: qoin.me addresses
  libreLogin: 'libregpt.login', // reserved: LibreTY / FrozenGPT sign-in
};
const enc = new TextEncoder();

export function derive(seed, label, length = 32) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('seed must be 32 bytes');
  return hkdf(sha256, seed, enc.encode(SALT), enc.encode(label), length);
}

const ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export function keyId(serializedPublicKey) {
  const h = sha256(serializedPublicKey);
  let bits = 0n;
  for (let i = 0; i < 5; i++) bits = (bits << 8n) | BigInt(h[i]);
  let s = 'FR-';
  for (let i = 7; i >= 0; i--) {
    s += ID_ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
    if (i === 4) s += '-';
  }
  return s;
}

// The fOTR ID Frosted and Frosted SMS show for this seed.
export function fotrId(seed) {
  const priv = derive(seed, LABELS.identity, 32);
  priv[0] &= 248; priv[31] &= 127; priv[31] |= 64;
  const pub = x25519.getPublicKey(priv);
  priv.fill(0);
  const ser = new Uint8Array(33); ser[0] = 0x05; ser.set(pub, 1);
  return keyId(ser);
}

// What one key sound means across Finux services.
export function servicesFor(seed) {
  return {
    qoinAddress: walletFromSeed(seed).address, // mQoin / My.Qoin wallet, ML-DSA-87 (the seed itself)
    fotrId: fotrId(seed),                       // Frosted, Frosted SMS
  };
}
