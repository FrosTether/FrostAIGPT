export type WorkFile = { path: string; body: string };
const encoder = new TextEncoder();

// Bare, relative source paths only. Never allow a model to choose special or hidden destinations.
function safePath(path: string): boolean {
  if (path.length > 180) return false;
  return path.split("/").every((part) =>
    /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(part) && !part.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) &&
    !/^(?:id_rsa|id_ed25519)(?:\.|$)|\.(?:pem|key|pfx|p12)$/i.test(part));
}

// Only explicit, closed file blocks are exported. Reject a malformed set rather than silently omit files.
export function workFiles(answer: string): WorkFile[] {
  if (answer.length > 512_000) return [];
  const files: WorkFile[] = [], names = new Set<string>();
  let block: { fence: string; path: string | null; body: string[] } | null = null;
  for (const line of answer.split(/\r?\n/)) {
    if (block) {
      if (line.trim() === block.fence) {
        if (block.path) {
          const name = block.path.toLowerCase();
          if (files.length >= 32 || names.has(name) ||
            [...names].some((other) => name.startsWith(other + "/") || other.startsWith(name + "/"))) return [];
          names.add(name);
          files.push({ path: block.path, body: block.body.length ? block.body.join("\n") + "\n" : "" });
        }
        block = null;
      } else if (block.path) block.body.push(line);
      continue;
    }
    const opening = line.match(/^(`{3,}|~{3,})(.*)$/);
    if (!opening) continue;
    const hint = opening[2].trim();
    const path = hint.startsWith("file:") ? hint.slice(5).trim() : null;
    if (path !== null && !safePath(path)) return [];
    block = { fence: opening[1], path, body: [] };
  }
  return block && block.path !== null ? [] : files;
}

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/** Uncompressed ZIP assembled locally. Entries are always plain data, never links or executables. */
export function workZip(answer: string): Uint8Array<ArrayBuffer> | null {
  const files = workFiles(answer);
  if (!files.length) return null;
  const entries = files.map(({ path, body }) => ({ name: encoder.encode(path), data: encoder.encode(body) }));
  const localSize = entries.reduce((n, entry) => n + 30 + entry.name.length + entry.data.length, 0);
  const centralSize = entries.reduce((n, entry) => n + 46 + entry.name.length, 0);
  const bytes = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(bytes.buffer);
  const w16 = (o: number, n: number) => view.setUint16(o, n, true);
  const w32 = (o: number, n: number) => view.setUint32(o, n, true);
  let local = 0, central = localSize;
  for (const { name, data } of entries) {
    const crc = crc32(data);
    w32(local, 0x04034b50); w16(local + 4, 20); w16(local + 12, 33);
    w32(local + 14, crc); w32(local + 18, data.length); w32(local + 22, data.length); w16(local + 26, name.length);
    bytes.set(name, local + 30); bytes.set(data, local + 30 + name.length);
    w32(central, 0x02014b50); w16(central + 4, 20); w16(central + 6, 20); w16(central + 14, 33);
    w32(central + 16, crc); w32(central + 20, data.length); w32(central + 24, data.length); w16(central + 28, name.length);
    w32(central + 42, local); bytes.set(name, central + 46);
    local += 30 + name.length + data.length; central += 46 + name.length;
  }
  w32(central, 0x06054b50); w16(central + 8, entries.length); w16(central + 10, entries.length);
  w32(central + 12, centralSize); w32(central + 16, localSize);
  return bytes;
}
