// Sign in with Google: link to an existing account, then sign in; never creates accounts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { handle, type Env } from "../src/app.ts";
import { createSoundKey, challengeMessage, sign, b64, type Identity } from "../lib/fotr.ts";
import { checkIdToken } from "../lib/google.ts";

const HOST = "libregpt.finux.tech";
const VAULT = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const assets = { html: "<html>app</html>", js: "/*js*/", css: "/*css*/", manifest: '{"name":"Finux"}', icons: { "/cookie-192.png": "iVBORw0KGgo=" },
  cookie: { html: "<html>cookie</html>", js: "/*cookie js*/", css: "/*cookie css*/" } };

// Gemini answers with whatever the test sets; every call is recorded.
function fakeGemini() {
  const state = { answer: "Sure.", calls: [] as { url: string; body: any }[] };
  const f = (async (url: string, init: any = {}) => {
    state.calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    if (url.includes("generativelanguage.googleapis.com/v1beta/models?")) {
      return Response.json({ models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }] });
    }
    if (url.includes(":generateContent")) return Response.json({ candidates: [{ content: { parts: [{ text: state.answer }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { f, state };
}

class Browser {
  cookie = "";
  env: Env; deps: any; host: string;
  constructor(env: Env, deps: any, host = HOST) { this.env = env; this.deps = deps; this.host = host; }
  async req(path: string, opts: { method?: string; body?: unknown } = {}) {
    const res = await handle(new Request(`https://${this.host}${path}`, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers: { "x-finux": "build", ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }), this.env, assets, this.deps);
    const sc = res.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* page */ }
    return { status: res.status, json, text, res };
  }
  async register(id: Identity, name: string, invite = "") {
    const ch = (await this.req("/api/auth/challenge", { body: { purpose: "register" } })).json;
    const signature = await sign(id.signingKey, challengeMessage("register", ch.challengeId, ch.nonce, this.host));
    return this.req("/api/auth/register", { body: { challengeId: ch.challengeId, publicKey: b64(id.publicKeySpki), signature, name, invite } });
  }
}

const ids: Identity[] = [];
async function identity(i: number) { while (ids.length <= i) ids.push(await createSoundKey(`cookie passphrase ${ids.length}!`, 100_000)); return ids[i]; }
async function setup() {
  const owner = await identity(0);
  const { f: gem, state } = fakeGemini();
  const g = { sub: "1234567890", nonce: "", tokenCalls: [] as any[] };
  const f = (async (url: string, init: any = {}) => {
    if (url === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(init.body);
      g.tokenCalls.push(Object.fromEntries(form));
      return Response.json({ id_token: jwt({ iss: "https://accounts.google.com", aud: CLIENT, sub: g.sub, nonce: g.nonce, exp: Math.floor(Date.now() / 1000) + 600, email: "jacob@example.com", email_verified: true }) });
    }
    return gem(url, init);
  }) as unknown as typeof fetch;
  const env: Env = { DB: database().db, FINUX_VAULT: VAULT, OWNER_USER_IDS: owner.userId, GEMINI_API_KEY: "gem-owner-key", GOOGLE_CLIENT_ID: CLIENT, GOOGLE_CLIENT_SECRET: "google-secret-123" };
  const deps = { fetchImpl: f };
  const ob = new Browser(env, deps);
  assert.equal((await ob.register(owner, "Jacob")).status, 200);
  return { env, deps, ob, state, g };
}
const CLIENT = "123-abc.apps.googleusercontent.com";
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (claims: unknown) => `${b64u({ alg: "RS256" })}.${b64u(claims)}.sig`;

// Follows Google's half of the dance: reads state and nonce from the auth URL, comes back with a code.
async function googleRound(b: Browser, g: { nonce: string }, authUrl: string, opts: { browserCookie?: string } = {}) {
  const u = new URL(authUrl);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  g.nonce = u.searchParams.get("nonce")!;
  const saved = b.cookie;
  if (opts.browserCookie !== undefined) b.cookie = opts.browserCookie;
  const r = await b.req(`/auth/google/callback?code=abc&state=${encodeURIComponent(u.searchParams.get("state")!)}`);
  if (opts.browserCookie !== undefined && !r.res.headers.get("set-cookie")?.includes("fz_session")) b.cookie = saved;
  return r;
}


test("Google: link from a signed-in account, then sign in with Google on a fresh browser", async () => {
  const { env, deps, ob, g } = await setup();
  assert.equal((await ob.req("/api/me")).json.google.linked, false);
  // Linking starts from the app (POST with the app's header), never from a bare link.
  const session = ob.cookie;
  const start = await ob.req("/api/google/link", { body: { next: "/cookie" } });
  assert.equal(start.status, 200);
  const gstate = start.res.headers.get("set-cookie")!.split(";")[0];
  assert.match(gstate, /^fz_gstate=/);
  ob.cookie = `${session}; ${gstate}`;
  const done = await googleRound(ob, g, start.json.url);
  assert.equal(done.status, 302);
  assert.equal(done.res.headers.get("location"), "/cookie?google=linked");
  assert.equal(g.tokenCalls[0].redirect_uri, `https://${HOST}/auth/google/callback`);
  assert.ok(g.tokenCalls[0].code_verifier.length >= 43);
  ob.cookie = session;
  const me = (await ob.req("/api/me")).json;
  assert.equal(me.google.linked, true);
  assert.equal(me.google.email, "jacob@example.com");

  // A new browser signs in with Google and lands in Cookie, signed in as the same account.
  const fresh = new Browser(env, deps);
  const go = await fresh.req("/auth/google/start?next=/cookie");
  assert.equal(go.status, 302);
  fresh.cookie = go.res.headers.get("set-cookie")!.split(";")[0];
  const back = await googleRound(fresh, g, go.res.headers.get("location")!);
  assert.equal(back.res.headers.get("location"), "/cookie?google=ok");
  const cookies = back.res.headers.get("set-cookie")!;
  const sess = cookies.match(/fz_session=[0-9a-f]{64}/)![0];
  assert.match(cookies, /fz_session=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict/);
  fresh.cookie = sess;
  assert.equal((await fresh.req("/api/me")).json.user.id, me.user.id);

  // Unlink: Google no longer gets in.
  assert.equal((await ob.req("/api/google/unlink", { body: {} })).status, 200);
  const again = new Browser(env, deps);
  const go2 = await again.req("/auth/google/start?next=/cookie");
  again.cookie = go2.res.headers.get("set-cookie")!.split(";")[0];
  const no = await googleRound(again, g, go2.res.headers.get("location")!);
  assert.equal(no.res.headers.get("location"), "/cookie?google=unlinked");
  assert.doesNotMatch(no.res.headers.get("set-cookie") ?? "", /fz_session=[0-9a-f]/);
});

test("Google: an unlinked Google account never creates an account", async () => {
  const { env, deps, g } = await setup();
  const b = new Browser(env, deps);
  const go = await b.req("/auth/google/start?next=/cookie");
  b.cookie = go.res.headers.get("set-cookie")!.split(";")[0];
  g.sub = "999";
  const r = await googleRound(b, g, go.res.headers.get("location")!);
  assert.equal(r.res.headers.get("location"), "/cookie?google=unlinked");
  assert.equal((await b.req("/api/me")).status, 401);
});

test("Google: the answer only counts in the browser that asked, once, and with the right nonce", async () => {
  const { env, deps, g } = await setup();
  const b = new Browser(env, deps);
  const go = await b.req("/auth/google/start?next=/cookie");
  const loc = go.res.headers.get("location")!;
  // Someone else's browser (no matching state cookie) can't finish it.
  const other = new Browser(env, deps);
  other.cookie = "fz_gstate=not-the-right-one";
  assert.equal((await googleRound(other, g, loc)).res.headers.get("location"), "/cookie?google=expired");
  // And the state is used up.
  b.cookie = go.res.headers.get("set-cookie")!.split(";")[0];
  assert.equal((await googleRound(b, g, loc)).res.headers.get("location"), "/cookie?google=expired");
  // Claims are checked.
  const now = Date.now(), exp = Math.floor(now / 1000) + 60;
  assert.equal(checkIdToken(jwt({ iss: "https://accounts.google.com", aud: "other.apps.googleusercontent.com", sub: "1", nonce: "n", exp }), { clientId: CLIENT, nonce: "n", now }), null);
  assert.equal(checkIdToken(jwt({ iss: "https://evil.example", aud: CLIENT, sub: "1", nonce: "n", exp }), { clientId: CLIENT, nonce: "n", now }), null);
  assert.equal(checkIdToken(jwt({ iss: "https://accounts.google.com", aud: CLIENT, sub: "1", nonce: "x", exp }), { clientId: CLIENT, nonce: "n", now }), null);
  assert.equal(checkIdToken(jwt({ iss: "https://accounts.google.com", aud: CLIENT, sub: "1", nonce: "n", exp: 100 }), { clientId: CLIENT, nonce: "n", now }), null);
  assert.deepEqual(checkIdToken(jwt({ iss: "accounts.google.com", aud: CLIENT, sub: "1", nonce: "n", exp, email: "a@b.c" }), { clientId: CLIENT, nonce: "n", now }), { sub: "1", email: null });
});

test("Google: off until the client ID and secret are set; linking needs the app's own request", async () => {
  const { env, deps, ob } = await setup();
  const off = new Browser({ ...env, GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined }, deps);
  assert.equal((await off.req("/auth/google/start?next=/cookie")).res.headers.get("location"), "/cookie?google=off");
  assert.equal((await off.req("/auth/google/start?next=https://evil.example")).res.headers.get("location"), "/cookie?google=off");
  const noHeader = await handle(new Request(`https://${HOST}/api/google/link`, { method: "POST", headers: { cookie: ob.cookie }, body: "{}" }), env, assets, deps);
  assert.equal(noHeader.status, 403);
});
