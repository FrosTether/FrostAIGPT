// QoinWeaver: the page's waveform must match frost-qore's Frostnote v4 renderer byte for byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { database } from "./database.ts";
import { handle, type Env } from "../src/app.ts";
// @ts-ignore plain browser module
import * as q from "../src/client/qoinweaver/core.mjs";

test("SHA3-256 matches node's", () => {
  for (const len of [0, 1, 135, 136, 137, 4096, 99_999]) {
    const d = new Uint8Array(len).map((_, i) => (i * 31 + 7) & 255);
    assert.equal(q.sha3(d), createHash("sha3-256").update(d).digest("hex"));
  }
});

test("frost-qore test vector: both halves and the FrostSync", () => {
  const r = q.rules(q.ZERO_VECTOR.seed);
  assert.equal(r.carrierHz, 174);
  assert.equal(q.sha3(q.pcmSeconds(r, 0, 4)), q.SYNC_DIGEST);
  assert.equal(q.sha3(q.pcmSeconds(r, 296, 4)), q.SYNC_DIGEST);
  const a = new q.Sha3_256(), b = new q.Sha3_256();
  for (let s = 0; s < 150; s++) a.update(q.pcmSeconds(r, s, 1));
  for (let s = 150; s < 300; s++) b.update(q.pcmSeconds(r, s, 1));
  assert.equal(a.digest(), q.ZERO_VECTOR.part_a);
  assert.equal(b.digest(), q.ZERO_VECTOR.part_b);
});

test("seed rules pick the carrier and last beat", () => {
  const r = q.rules("9f3a1c0b7e2d4f6a8b1c3e5d7f9a0b2c4d6e8f1a3b5c7d9e0f2a4b6c8d0e1f2a");
  assert.equal(r.carrierHz, 417);
  assert.equal(r.alphaHz, 11.11);
  assert.throws(() => q.rules("abc"));
});

test("/qoinweaver is served on its own with a tight policy", async () => {
  const env = { DB: database().db } as unknown as Env;
  const local = { "/qoinweaver": "<html>qw</html>", "/qoinweaver/worker.mjs": "//w" };
  const assets = { html: "<html>app</html>", js: "", css: "", local };
  const page = await handle(new Request("https://libregpt.finux.tech/qoinweaver"), env, assets, {});
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "<html>qw</html>");
  assert.match(page.headers.get("content-type")!, /text\/html/);
  assert.match(page.headers.get("content-security-policy")!, /connect-src|default-src 'none'/);
  const w = await handle(new Request("https://libregpt.finux.tech/qoinweaver/worker.mjs"), env, assets, {});
  assert.match(w.headers.get("content-type")!, /javascript/);
});
