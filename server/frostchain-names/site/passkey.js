// Locks the two files with a passkey instead of passwords. The passkey's PRF extension turns a fixed label into
// 32 secret bytes that only that passkey can make, after a fingerprint, face or screen lock. Those bytes take
// the password's place, so the file formats stay the same. The wallet and spend files use different labels:
// opening the wallet file never produces the key to the spend file.
const LABELS = { wallet: 'FROSTCHAIN_WALLET_FILE_V1', spend: 'FROSTCHAIN_SPEND_FILE_V1' };
const label = (kind) => new TextEncoder().encode(LABELS[kind]);
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

export const canUsePasskeys = () => typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;

const NO_PRF = 'This browser or passkey app can’t lock files with a passkey. Try Chrome with Google Password Manager, or Safari with iCloud Keychain. Or use passwords instead.';

async function prompt(ask) {
  try { return await ask(); } catch (e) {
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') throw new Error('The passkey prompt was closed. Try again when you’re ready.');
    throw new Error(NO_PRF);
  }
}

/** Asks for a passkey and returns one key for each kind, in order. Without `id` the person picks the passkey. */
export async function unlock(kinds, id) {
  const [first, second] = kinds.map(label);
  const answer = await prompt(() => navigator.credentials.get({ publicKey: {
    challenge: random(32), userVerification: 'required', allowCredentials: id ? [{ type: 'public-key', id }] : [],
    extensions: { prf: { eval: { first, ...(second && { second }) } } },
  } }));
  const { first: a, second: b } = answer.getClientExtensionResults().prf?.results ?? {};
  if (!a || (second && !b)) throw new Error(NO_PRF);
  return [a, b].slice(0, kinds.length).map((bytes) => 'passkey1-' + btoa(String.fromCharCode(...new Uint8Array(bytes.buffer ?? bytes))));
}

/** Makes a new passkey and returns its id and both keys. It uses it once, so that nothing is ever locked with one that can't open it. */
export async function newPasskey(name) {
  const made = await prompt(() => navigator.credentials.create({ publicKey: {
    challenge: random(32), rp: { name: 'Frostchain names' },
    user: { id: random(16), name: `${name}.frostchain`, displayName: `${name}.frostchain wallet` },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    extensions: { prf: {} },
  } }));
  // Samsung Pass doesn't say here that it supports PRF, but then answers with it. So only the use below decides.
  return { id: made.rawId, keys: await unlock(['wallet', 'spend'], made.rawId) };
}
