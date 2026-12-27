// Runs worker.js on this machine for the two-phone test, with memory in place of Cloudflare KV.
import { createServer } from 'node:http';
import worker from './worker.js';

const store = new Map();
const env = { KEYS: {
  async put(key, value) { store.set(key, new Uint8Array(value)); },
  async get(key) { return store.get(key) || null; },
} };

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const answer = await worker.fetch(new Request('http://localhost' + req.url, {
    method: req.method, headers: req.headers, body: body.length ? body : undefined,
  }), env);
  console.log(req.method, req.url, answer.status);
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  res.end(Buffer.from(await answer.arrayBuffer()));
}).listen(8787, '127.0.0.1');
