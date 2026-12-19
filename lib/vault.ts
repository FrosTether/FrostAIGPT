// Same sealed format as the existing provider_keys rows:
// AES-GCM, random 12-byte IV, AAD "owner|service", stored as base64(iv).base64(ciphertext).
// FINUX_VAULT is the existing 32-byte hex key. Never regenerate it.

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function importKey(hex: string): Promise<CryptoKey> {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("FINUX_VAULT must be 32 bytes of hex");
  const raw = Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(vaultHex: string, owner: string, service: string, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`${owner}|${service}`) },
    await importKey(vaultHex),
    new TextEncoder().encode(secret),
  );
  return `${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

export async function open(vaultHex: string, owner: string, service: string, sealed: string): Promise<string> {
  const [iv, ct] = sealed.split(".");
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(iv), additionalData: new TextEncoder().encode(`${owner}|${service}`) },
    await importKey(vaultHex),
    unb64(ct),
  );
  return new TextDecoder().decode(pt);
}
