// FrostBox owner sign-in, traced step by step with throwaway sound keys (no real credentials).
// Virgo sign-in → session cookie → /api/me → /frostbox → /api/dino/inbox → owner binding → inbox storage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { handle, type Env } from "../src/app.ts";
import { createSoundKey, challengeMessage, sign, b64, type Identity } from "../lib/fotr.ts";

const HOST = "frozengpt.finux.tech";
const VAULT = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const assets = { html: "<html>app</html>", js: "", css: "", sw: "", manifest: "{}", icons: {} };

class Browser {
  cookie = "";
  env: Env;
  constructor(env: Env) { this.env = env; }
  async req(path: string, opts: { body?: unknown } = {}) {
    const res = await handle(new Request(`https://${HOST}${path}`, {
      method: opts.body !== undefined ? "POST" : "GET",
      headers: { "x-finux": "build", ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }), this.env, assets, { fetchImpl: async () => { throw Error("no network in this test"); } });
    const sc = res.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    return { status: res.status, json: await res.json().catch(() => null) as any };
  }
  async auth(purpose: "register" | "login", id: Identity, name = "", invite = "") {
    const ch = (await this.req("/api/auth/challenge", { body: { purpose } })).json;
    const signature = await sign(id.signingKey, challengeMessage(purpose, ch.challengeId, ch.nonce, HOST));
    return this.req("/api/auth/" + purpose, { body: { challengeId: ch.challengeId, signature, userId: id.userId,
      publicKey: b64(id.publicKeySpki), name, invite } });
  }
}

const keys: Identity[] = [];
const key = async (i: number) => { while (keys.length <= i) keys.push(await createSoundKey(`test passphrase ${keys.length}!!`, 100_000)); return keys[i]; };

// Production as read on Dec 31: two owner accounts, FrostBox bound to the newer one,
// and migration 0016 (dino_inbox, dino_calls) never applied to the live database.
async function production(opts: { migration0016: boolean }) {
  const { db, raw } = database();
  if (!opts.migration0016) raw.exec("DROP TABLE dino_inbox; DROP TABLE dino_calls;");
  const daily = await key(0), dinoKey = await key(1);
  const env: Env = { DB: db, FINUX_VAULT: VAULT, OWNER_USER_IDS: `${daily.userId},${dinoKey.userId}`, DINO_OWNER_ID: dinoKey.userId } as Env;
  const daily_b = new Browser(env), dino_b = new Browser(env);
  assert.equal((await daily_b.auth("register", daily, "frostqore")).status, 200);
  assert.equal((await dino_b.auth("register", dinoKey, "Dinosaur")).status, 200);
  return { env, db, daily_b, dino_b, daily, dinoKey };
}

test("step 1-3: both owner keys sign in, get a session and pass /api/me as members", async () => {
  const p = await production({ migration0016: true });
  for (const b of [p.daily_b, p.dino_b]) {
    const me = (await b.req("/api/me")).json;
    assert.equal(me.owner, true);
    assert.equal(me.member, true); // boot() then sends the browser to /frostbox
  }
});

test("step 4: the designated key with migration 0016 missing gets a clear setup message, not a server error", async () => {
  const p = await production({ migration0016: false });
  const r = await p.dino_b.req("/api/dino/inbox?done=0");
  assert.equal(r.status, 503);
  assert.equal(r.json.code, "inbox_setup");
  assert.match(r.json.error, /0016/);
  assert.doesNotMatch(r.json.error, /sign in/i); // signing in again can't fix a missing table
  // The owner-only Telnyx check never touches the inbox table, so it still answers.
  assert.equal((await p.dino_b.req("/api/dino/telnyx/status")).json.configured, false);
});

test("step 5: an owner on the other owner key is told which account FrostBox is linked to", async () => {
  const p = await production({ migration0016: true });
  const r = await p.daily_b.req("/api/dino/inbox?done=0");
  assert.equal(r.status, 403);
  assert.equal(r.json.code, "inbox_account");
  assert.equal(r.json.expected, "Dinosaur");
  assert.ok(r.json.error.includes(`frozengpt-soundkey-${p.dinoKey.userId.slice(3, 11)}.wav`));
  assert.ok(!r.json.error.includes(p.dinoKey.userId));
  // Switching to the linked key opens the inbox. No new identity is involved.
  assert.equal((await p.daily_b.auth("login", p.dinoKey)).status, 200);
  assert.equal((await p.daily_b.req("/api/dino/inbox?done=0")).status, 200);
});

test("ordinary, pending and signed-out accounts stay denied and learn nothing about the owner", async () => {
  const p = await production({ migration0016: true });
  const inv = (await p.daily_b.req("/api/invites", { body: { days: 7 } })).json.token;
  const memberB = new Browser(p.env), pendingB = new Browser(p.env), anon = new Browser(p.env);
  assert.equal((await memberB.auth("register", await key(2), "Member", inv)).status, 200);
  assert.equal((await pendingB.auth("register", await key(3), "Waiting")).status, 200);
  const m = await memberB.req("/api/dino/inbox?done=0");
  assert.equal(m.status, 403);
  assert.equal(m.json.code, "inbox_account");
  assert.equal(m.json.expected, undefined);
  assert.equal((await memberB.req("/api/dino/telnyx/status")).status, 403);
  const waiting = await pendingB.req("/api/dino/inbox?done=0");
  const signedOut = await anon.req("/api/dino/inbox?done=0");
  assert.equal(waiting.json.code, "pending");
  assert.equal(signedOut.status, 401);
  for (const response of [m, waiting, signedOut]) {
    assert.doesNotMatch(JSON.stringify(response.json), /Dinosaur|frozengpt-soundkey|\.wav/);
  }
});
