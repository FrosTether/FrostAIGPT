// Frosted SMS key server: holds the big post-quantum (ML-KEM) part of an SMS key exchange for a
// few days, so the texts only carry a 16-byte reference. Everything stored is public key material
// (a public key with its signature, or a KEM ciphertext). Blobs are content-addressed: the
// reference is the first 16 bytes of SHA-256(blob), checked here and again on the phone, so a
// stored blob can't be swapped.
const MAX_BYTES = 16384;
const TTL_SECONDS = 7 * 24 * 3600;
const REF = /^\/v1\/([0-9a-f]{32})$/;

async function refOf(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      return new Response('Frosted key server\n', { headers: { 'content-type': 'text/plain' } });
    }
    const m = url.pathname.match(REF);
    if (!m) return new Response('Not found\n', { status: 404 });
    const ref = m[1];

    if (request.method === 'PUT') {
      const len = Number(request.headers.get('content-length') || '0');
      if (len > MAX_BYTES) return new Response('Too large\n', { status: 413 });
      const body = new Uint8Array(await request.arrayBuffer());
      if (body.length === 0 || body.length > MAX_BYTES) return new Response('Bad size\n', { status: 413 });
      if ((await refOf(body)) !== ref) return new Response('Reference does not match\n', { status: 400 });
      await env.KEYS.put(ref, body, { expirationTtl: TTL_SECONDS });
      return new Response(null, { status: 204 });
    }

    if (request.method === 'GET') {
      const value = await env.KEYS.get(ref, 'arrayBuffer');
      if (!value) return new Response('Not found\n', { status: 404 });
      return new Response(value, {
        headers: { 'content-type': 'application/octet-stream', 'cache-control': 'public, max-age=604800, immutable' },
      });
    }

    return new Response('Method not allowed\n', { status: 405, headers: { allow: 'GET, PUT' } });
  },
};
