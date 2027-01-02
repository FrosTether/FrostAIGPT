// End-to-end tests of the Worker's request handling, against SQLite running the real migrations.
import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { handle, githubRawUrl, type Env } from "../src/app.ts";
import { createSoundKey, challengeMessage, sign, b64, type Identity } from "../lib/fotr.ts";

const HOST = "frozengpt.finux.tech";
const ITER = 100_000;
const assets = { html: "<html>app</html>", js: "/*js*/", css: "/*css*/", sw: "/*sw*/", manifest: '{"name":"Finux"}', icons: { "/icon-192.png": "iVBORw0KGgo=" } };

const d1 = () => database().db;

// Fake providers. Records which key paid for each call.
function fakeFetch() {
  const calls: { url: string; key: string | null; body: any }[] = [];
  const f = (async (url: string, init: any = {}) => {
    // Like Cloudflare Workers before compatibility date 2026-12-22: redirect "error" rejects before sending.
    if (init.redirect === "error") throw new TypeError('Unsupported redirect mode "error"');
    const h = init.headers ?? {};
    const key = h.authorization?.replace("Bearer ", "") ?? h["x-api-key"] ?? h["x-goog-api-key"] ?? null;
    calls.push({ url, key, body: init.body ? JSON.parse(init.body) : null });
    if (key === "bad-key-000000") return new Response(JSON.stringify({ error: { message: "invalid key" } }), { status: 401 });
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "m1" }, { id: "m2" }] });
    if (url.startsWith("https://generativelanguage.googleapis.com/v1beta/models?")) return Response.json({ models: [{ name: "models/m1", supportedGenerationMethods: ["generateContent"] }] });
    if (url.startsWith("https://generativelanguage.googleapis.com/") && url.endsWith(":generateContent")) {
      const plan = JSON.parse(init.body ?? "{}")?.systemInstruction?.parts?.[0]?.text?.includes("planner for Liberty");
      if (plan && globalThis.__plannerReply !== undefined) return Response.json({ candidates: [{ content: { parts: [{ text: globalThis.__plannerReply }] } }] });
      return Response.json({ candidates: [{ content: { parts: [{ text: "gemini says hi" }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } });
    }
    if (url.includes("api.openai.com/v1/responses")) {
      if (globalThis.__failOpenAI) return new Response("{}", { status: 400 });
      if (globalThis.__credits429) return new Response(JSON.stringify({ error: { message: "You have no credits remaining." } }), { status: 429 });
      return Response.json({ model: "m1", output_text: "openai says hi", usage: { input_tokens: 100, output_tokens: 50 } });
    }
    if (url.includes("api.anthropic.com/v1/messages")) return Response.json({ model: "m1", content: [{ type: "text", text: globalThis.__labelled ? "[Claude] claude says hi" : "claude says hi" }], usage: { input_tokens: 100, output_tokens: 50 } });
    if (url.includes("api.meta.ai/v1/chat/completions")) return Response.json({ model: "m1", choices: [{ message: { content: "muse says hi" } }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
    if (url.includes("api.groq.com/openai/v1/chat/completions")) {
      if (globalThis.__failGroq) return new Response("{}", { status: 401 });
      return Response.json({ model: "meta-llama/llama-4-maverick-17b-128e-instruct", choices: [{ message: { content: "llama says hi" } }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
    }
    if (url.includes("api.x.ai/v1/chat/completions")) return Response.json({ model: "m1", choices: [{ message: { content: "grok says hi" } }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
    if (url === "https://raw.githubusercontent.com/FrosTether/frost-qore/main/README.md") return new Response("# frost-qore\nhello");
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { f, calls };
}
declare global { var __failGroq: boolean | undefined; var __plannerReply: string | undefined; var __failOpenAI: boolean | undefined; var __credits429: boolean | undefined; var __labelled: boolean | undefined; }

class Browser {
  cookie = "";
  env: Env;
  deps: any;
  constructor(env: Env, deps: any) { this.env = env; this.deps = deps; }
  async req(path: string, opts: { method?: string; body?: unknown; noHeader?: boolean; headers?: Record<string, string>; raw?: string } = {}) {
    const headers: Record<string, string> = { ...(opts.noHeader ? {} : { "x-finux": "build" }), ...(this.cookie ? { cookie: this.cookie } : {}), ...(opts.headers ?? {}) };
    const res = await handle(new Request(`https://${HOST}${path}`, {
      method: opts.method ?? (opts.body !== undefined || opts.raw !== undefined ? "POST" : "GET"),
      headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    }), this.env, assets, this.deps);
    const sc = res.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    return { status: res.status, json: await res.json().catch(() => null) as any, res };
  }
  async register(id: Identity, name: string, invite = "") {
    const ch = (await this.req("/api/auth/challenge", { body: { purpose: "register" } })).json;
    const signature = await sign(id.signingKey, challengeMessage("register", ch.challengeId, ch.nonce, HOST));
    return this.req("/api/auth/register", { body: { challengeId: ch.challengeId, publicKey: b64(id.publicKeySpki), signature, name, invite } });
  }
  async login(id: Identity) {
    const ch = (await this.req("/api/auth/challenge", { body: { purpose: "login" } })).json;
    const signature = await sign(id.signingKey, challengeMessage("login", ch.challengeId, ch.nonce, HOST));
    return this.req("/api/auth/login", { body: { challengeId: ch.challengeId, userId: id.userId, signature } });
  }
}

const VAULT = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const ids: Identity[] = [];
async function identity(i: number): Promise<Identity> {
  while (ids.length <= i) ids.push(await createSoundKey(`passphrase number ${ids.length}!`, ITER));
  return ids[i];
}
async function setup(extra: Partial<Env> = {}) {
  const owner = await identity(0);
  const { f, calls } = fakeFetch();
  const env: Env = { DB: d1(), FINUX_VAULT: VAULT, OWNER_USER_IDS: owner.userId, OPENAI_API_KEY: "sk-owner-openai-key", ANTHROPIC_API_KEY: "sk-ant-owner-key", ...extra };
  const deps = { fetchImpl: f };
  const ob = new Browser(env, deps);
  assert.equal((await ob.register(owner, "Jacob")).status, 200);
  return { env, deps, calls, ob, owner };
}
async function member(s: Awaited<ReturnType<typeof setup>>, i: number, name: string) {
  const inv = (await s.ob.req("/api/invites", { body: { days: 7 } })).json.token;
  const b = new Browser(s.env, s.deps);
  const r = await b.register(await identity(i), name, inv);
  assert.equal(r.status, 200);
  return b;
}
const uuid = () => crypto.randomUUID();

test("API refuses calls that don't come from the app's own page", async () => {
  const { ob } = await setup();
  assert.equal((await ob.req("/api/me", { noHeader: true })).status, 403);
  assert.equal((await ob.req("/api/me")).status, 200);
  const page = await ob.req("/");
  assert.match(page.res.headers.get("content-security-policy") ?? "", /script-src 'self'/);
});

test("owner signs up with a sound key and gets the Owner plan; server stores only the public key", async () => {
  const { ob, owner } = await setup();
  const me = (await ob.req("/api/me")).json;
  assert.equal(me.user.id, owner.userId);
  assert.equal(me.owner, true);
  assert.equal(me.member, true);
  assert.equal(me.plan.id, "owner");
  assert.match(ob.cookie, /^fz_session=[0-9a-f]{64}$/);
});

test("sign-in: right key works, challenges are single-use, other hosts and unknown keys fail", async () => {
  const { env, deps, owner } = await setup();
  const b = new Browser(env, deps);
  assert.equal((await b.login(owner)).status, 200);
  assert.equal((await b.req("/api/me")).json.user.id, owner.userId);
  // replay the same challenge
  const ch = (await b.req("/api/auth/challenge", { body: { purpose: "login" } })).json;
  const sig = await sign(owner.signingKey, challengeMessage("login", ch.challengeId, ch.nonce, HOST));
  assert.equal((await b.req("/api/auth/login", { body: { challengeId: ch.challengeId, userId: owner.userId, signature: sig } })).status, 200);
  assert.equal((await b.req("/api/auth/login", { body: { challengeId: ch.challengeId, userId: owner.userId, signature: sig } })).status, 400);
  // signed for a different site
  const ch2 = (await b.req("/api/auth/challenge", { body: { purpose: "login" } })).json;
  const sig2 = await sign(owner.signingKey, challengeMessage("login", ch2.challengeId, ch2.nonce, "evil.example"));
  assert.equal((await b.req("/api/auth/login", { body: { challengeId: ch2.challengeId, userId: owner.userId, signature: sig2 } })).status, 401);
  // someone else's key claiming to be the owner
  const stranger = await identity(3);
  const ch3 = (await b.req("/api/auth/challenge", { body: { purpose: "login" } })).json;
  const sig3 = await sign(stranger.signingKey, challengeMessage("login", ch3.challengeId, ch3.nonce, HOST));
  assert.equal((await b.req("/api/auth/login", { body: { challengeId: ch3.challengeId, userId: owner.userId, signature: sig3 } })).status, 401);
  // expired challenge
  const ch4 = (await b.req("/api/auth/challenge", { body: { purpose: "login" } })).json;
  const late = new Browser(env, { ...deps, now: () => Date.now() + 10 * 60_000 });
  const sig4 = await sign(owner.signingKey, challengeMessage("login", ch4.challengeId, ch4.nonce, HOST));
  assert.equal((await late.req("/api/auth/login", { body: { challengeId: ch4.challengeId, userId: owner.userId, signature: sig4 } })).status, 400);
  // sign out ends the session
  assert.equal((await b.req("/api/auth/logout", { body: {} })).status, 200);
  assert.equal((await b.req("/api/me")).status, 401);
});

test("invite-only: no invite means waiting for approval; invites work once; owner can approve and revoke", async () => {
  const s = await setup();
  const waiting = new Browser(s.env, s.deps);
  const w = await identity(1);
  await waiting.register(w, "Walk-in");
  assert.equal((await waiting.req("/api/me")).json.member, false);
  assert.equal((await waiting.req("/api/ask", { body: {} })).json.code, "pending");
  assert.equal((await waiting.req("/api/admin/users")).status, 403);
  await s.ob.req("/api/admin/approve", { body: { userId: w.userId } });
  assert.equal((await waiting.req("/api/me")).json.member, true);
  await s.ob.req("/api/admin/revoke", { body: { userId: w.userId } });
  assert.equal((await waiting.req("/api/me")).status, 401); // sessions ended
  // invite single use
  const inv = (await s.ob.req("/api/invites", { body: { days: 7 } })).json.token;
  const a = new Browser(s.env, s.deps);
  assert.equal((await a.register(await identity(2), "Alice", inv)).status, 200);
  const c = new Browser(s.env, s.deps);
  assert.equal((await c.register(await identity(3), "Carol", inv)).status, 400);
  // only the owner sends site invites
  assert.equal((await a.req("/api/invites", { body: { days: 7 } })).status, 403);
});

test("Free accounts never spend the owner's server keys", async () => {
  const s = await setup();
  const alice = await member(s, 2, "Alice");
  const r = await alice.req("/api/ask", { body: { room: "private", prompt: "hi", requestId: uuid(), providers: [{ id: "openai", model: "m1" }], mode: "frozen" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.results[0].ok, false);
  assert.equal(r.json.results[0].code, "no_key");
  assert.equal(s.calls.filter((c) => c.key === "sk-owner-openai-key").length, 0);
});

test("BYO keys: tested, sealed, used for the user's own calls, never returned; plan limits enforced", async () => {
  const s = await setup();
  const alice = await member(s, 2, "Alice");
  assert.equal((await alice.req("/api/keys/openai", { method: "PUT", body: { key: "bad-key-000000" } })).status, 400);
  const put = await alice.req("/api/keys/openai", { method: "PUT", body: { key: "sk-alice-openai-123456" } });
  assert.deepEqual(put.json.models, ["m1", "m2"]);
  await alice.req("/api/keys/anthropic", { method: "PUT", body: { key: "sk-ant-alice-1234567" } });
  const keys = await alice.req("/api/keys");
  assert.deepEqual(keys.json.keys.sort(), ["anthropic", "openai"]);
  assert.doesNotMatch(JSON.stringify(keys.json), /sk-alice/);
  // On Free, Frozen AI picks the AIs; choosing them yourself needs Light or Pro.
  const manual = await alice.req("/api/ask", { body: { room: "private", prompt: "hello", requestId: uuid(), providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }] } });
  assert.equal(manual.status, 402);
  assert.equal(manual.json.code, "upgrade_required");
  const r = await alice.req("/api/ask", { body: { room: "private", prompt: "debug this python code", requestId: uuid(), providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }], mode: "frozen" } });
  assert.deepEqual(r.json.results.map((x: any) => x.ok), [true, true]);
  assert.ok(s.calls.some((c) => c.url.includes("/responses") && c.key === "sk-alice-openai-123456"));
  assert.equal(s.calls.filter((c) => c.key === "sk-owner-openai-key" || c.key === "sk-ant-owner-key").length, 0);
  // Free: 2 models max, no cross-review, no team rooms
  const three = await alice.req("/api/ask", { body: { room: "private", prompt: "x", requestId: uuid(), providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "xai", model: "m1" }] } });
  assert.equal(three.status, 402);
  assert.equal((await alice.req("/api/ask", { body: { room: "private", prompt: "x", requestId: uuid(), crossReview: true, providers: [{ id: "openai", model: "m1" }] } })).status, 402);
  assert.equal((await alice.req("/api/rooms", { body: { name: "team" } })).status, 402);
});

test("the same question sent twice is answered and paid for once", async () => {
  const s = await setup();
  const id = uuid();
  const body = { room: "private", prompt: "once please", requestId: id, providers: [{ id: "openai", model: "m1" }] };
  const [a, b] = await Promise.all([s.ob.req("/api/ask", { body }), s.ob.req("/api/ask", { body })]);
  const again = await s.ob.req("/api/ask", { body });
  assert.equal(s.calls.filter((c) => c.url.includes("/responses")).length, 1);
  assert.ok([a, b, again].some((r) => r.json.results[0].ok));
  assert.equal(again.json.results[0].repeated, true);
  const posts = (await s.ob.req("/api/posts?room=private")).json.posts;
  assert.equal(posts.filter((p: any) => p.kind === "question").length, 1);
  assert.equal(posts.filter((p: any) => p.kind === "answer").length, 1);
});

test("Pro uses only the customer's own keys, never the owner's", async () => {
  const s = await setup({ MODEL_PRICES: JSON.stringify({ "openai:m1": [100, 400] }) });
  const alice = await member(s, 2, "Alice");
  await s.env.DB.prepare(`INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, updated) VALUES (?, 'pro', 'active', ?, 'stripe', ?)`)
    .bind((await identity(2)).userId, Date.now() + 86_400_000, Date.now()).run();
  assert.equal((await alice.req("/api/me")).json.plan.id, "pro");
  const before = s.calls.length;
  const r = await alice.req("/api/ask", { body: { room: "private", prompt: "p", requestId: uuid(), providers: [{ id: "openai", model: "m1" }] } });
  assert.equal(r.json.results[0].ok, false);
  assert.equal(r.json.results[0].code, "no_key");
  assert.equal(s.calls.length, before); // no provider call was made on the owner's key
});

test("tenants are isolated: private rooms, team rooms and keys", async () => {
  const s = await setup();
  await s.ob.req("/api/ask", { body: { room: "private", prompt: "owner secret plan", requestId: uuid(), providers: [{ id: "openai", model: "m1" }] } });
  const alice = await member(s, 2, "Alice");
  const posts = (await alice.req("/api/posts?room=private")).json.posts;
  assert.equal(posts.length, 0);
  const room = (await s.ob.req("/api/rooms", { body: { name: "Core", repo: "FrosTether/FrostAIGPT" } })).json.room;
  assert.equal((await alice.req(`/api/posts?room=team:${room.id}`)).status, 403);
  assert.equal((await alice.req("/api/ask", { body: { room: `team:${room.id}`, prompt: "x", requestId: uuid(), providers: [{ id: "openai", model: "m1" }] } })).status, 403);
  assert.equal((await alice.req(`/api/models/openai`)).json.code, "no_key"); // owner's server key isn't offered to her
  // room invite gives access; revoking takes it away
  const t = (await s.ob.req("/api/invites", { body: { roomId: room.id, role: "member" } })).json.token;
  assert.equal((await alice.req("/api/invites/redeem", { body: { token: t } })).status, 200);
  assert.equal((await alice.req(`/api/posts?room=team:${room.id}`)).status, 200);
  await s.ob.req(`/api/rooms/${room.id}/revoke`, { body: { userId: (await identity(2)).userId } });
  assert.equal((await alice.req(`/api/posts?room=team:${room.id}`)).status, 403);
});

test("a failed model shows its error, keeps the others, and Retry runs it again without re-asking the rest", async () => {
  const s = await setup();
  globalThis.__failOpenAI = true;
  const requestId = uuid();
  const providers = [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }];
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId, providers } });
  assert.deepEqual(r.json.results.map((x: any) => x.ok), [false, true]);
  assert.match(r.json.results[0].message, /GPT: HTTP 400/);
  globalThis.__failOpenAI = false;
  const noRetry = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId, providers: [providers[0]] } });
  assert.equal(noRetry.json.results[0].code, "failed_before");
  const retry = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId, providers: [providers[0]], retry: true } });
  assert.equal(retry.json.results[0].ok, true);
  assert.equal(s.calls.filter((c) => c.url.includes("/messages")).length, 1);
});

test("team review uses Claude and Gemini, including with the old saved admin pair", async () => {
  for (const admins of [undefined, ["openai", "anthropic"]]) {
    const s = await setup({ GEMINI_API_KEY: "owner-gemini-key" });
    const requestId = uuid();
    const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId, crossReview: true, admins,
      providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "gemini", model: "m1" }] } });
    assert.equal(r.json.results.filter((x: any) => x.ok).length, 3);
    assert.deepEqual(r.json.reviews.map((x: any) => x.provider).sort(), ["anthropic", "gemini"]);
    assert.ok(r.json.reviews.every((x: any) => x.ok));
    assert.equal(s.calls.filter(c => c.url.includes("api.openai.com")).length, 1);
    const gemini = s.calls.filter(c => c.url.endsWith(":generateContent"));
    assert.equal(gemini.length, 2);
    assert.match(gemini[1].body.systemInstruction.parts[0].text, /Feminine Goddess ♊/);
    assert.match(JSON.stringify(gemini[1].body.contents), /openai says hi/);
    for (const c of s.calls.filter(c => c !== gemini[1])) assert.doesNotMatch(JSON.stringify(c.body), /Feminine Goddess/);
    const posts = (await s.ob.req("/api/posts?room=private")).json.posts;
    assert.ok(posts.some((p: any) => p.kind === "review" && p.author === "Gemini · Feminine Goddess ♊"));
    assert.ok(posts.some((p: any) => p.kind === "answer" && p.author === "Gemini"));
  }
});

test("GPT is answer-only in fallback review and Gemini is never summoned when unselected", async () => {
  const s = await setup({ META_API_KEY: "owner-meta-key", GEMINI_API_KEY: "owner-gemini-key" });
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), crossReview: true,
    admins: ["openai"], providers: [{ id: "openai", model: "m1" }, { id: "meta", model: "m1" }] } });
  assert.deepEqual(r.json.reviews.map((x: any) => x.provider), ["meta"]);
  assert.equal(s.calls.filter(c => c.url.includes("api.openai.com")).length, 1);
  assert.equal(s.calls.filter(c => c.url.endsWith(":generateContent")).length, 0);
});

test("pass-off chain: models run in order, each sees the earlier steps, the last gives the final answer", async () => {
  const s = await setup({ META_API_KEY: "owner-meta-key" } as any);
  const requestId = uuid();
  const ask = (retry = false) => s.ob.req("/api/ask", { body: { room: "private", prompt: "build it", requestId, mode: "chain", retry,
    providers: [{ id: "anthropic", model: "m1", role: "Draft a plan" }, { id: "openai", model: "m1", role: "Write the code" }, { id: "meta", model: "m1" }] } });
  const r = await ask();
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results.map((x: any) => [x.provider, x.ok]), [["anthropic", true], ["openai", true], ["meta", true]]);
  assert.deepEqual(r.json.reviews, []);
  const order = s.calls.filter((c) => !c.url.endsWith("/models")).map((c) => c.url);
  assert.ok(order[0].includes("anthropic") && order[1].includes("openai") && order[2].includes("meta.ai"));
  const gpt = JSON.stringify(s.calls.find((c) => c.url.includes("openai.com/v1/responses"))!.body);
  assert.ok(gpt.includes("claude says hi"), "step 2 sees step 1's work");
  assert.ok(gpt.includes("Write the code"), "step 2 gets its job");
  const muse = JSON.stringify(s.calls.find((c) => c.url.includes("api.meta.ai"))!.body);
  assert.ok(muse.includes("claude says hi") && muse.includes("openai says hi"), "the last step sees every earlier step");
  assert.ok(muse.includes("last step"));
  const posts = (await s.ob.req("/api/posts?room=private")).json.posts.filter((p: any) => p.request_id === requestId && p.kind === "pass");
  assert.deepEqual(posts.map((p: any) => p.author), ["Claude", "GPT", "Muse"]);
  // Retrying the same chain doesn't call (or charge) the finished steps again.
  const before = s.calls.length;
  const again = await ask(true);
  assert.ok(again.json.results.every((x: any) => x.ok && x.repeated));
  assert.equal(s.calls.length, before);
});

test("pass-off chain: a failed step is skipped and the chain carries on", async () => {
  const s = await setup({ META_API_KEY: "owner-meta-key" } as any);
  globalThis.__failOpenAI = true;
  try {
    const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), mode: "chain",
      providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "meta", model: "m1" }] } });
    assert.deepEqual(r.json.results.map((x: any) => x.ok), [false, true, true]);
    const muse = JSON.stringify(s.calls.find((c) => c.url.includes("api.meta.ai"))!.body);
    assert.ok(muse.includes("claude says hi"));
  } finally { globalThis.__failOpenAI = false; }
});

test("a custom reviewer still gives the final word", async () => {
  const s = await setup({ META_API_KEY: "owner-meta-key" } as any);
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), crossReview: true, admins: ["meta", "bogus"],
    providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "meta", model: "m1" }] } });
  assert.deepEqual(r.json.reviews.map((x: any) => x.provider), ["meta"]);
});

test("Build mode tells the models to produce complete runnable files; Chat mode doesn't", async () => {
  const s = await setup();
  await s.ob.req("/api/ask", { body: { room: "private", prompt: "a todo app", requestId: uuid(), intent: "build", providers: [{ id: "anthropic", model: "m1" }] } });
  const built = s.calls.filter((c) => c.url.includes("anthropic.com/v1/messages")).pop()!.body.system;
  assert.ok(built.includes("Build mode"));
  await s.ob.req("/api/ask", { body: { room: "private", prompt: "hi", requestId: uuid(), providers: [{ id: "anthropic", model: "m1" }] } });
  const chat = s.calls.filter((c) => c.url.includes("anthropic.com/v1/messages")).pop()!.body.system;
  assert.ok(!chat.includes("Build mode"));
});

test("review falls back to eligible models when no admin answered", async () => {
  const s = await setup({ META_API_KEY: "owner-meta-key", XAI_API_KEY: "owner-xai-key" } as any);
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), crossReview: true, providers: [{ id: "meta", model: "m1" }, { id: "xai", model: "m1" }] } });
  assert.deepEqual(r.json.reviews.map((x: any) => x.provider).sort(), ["meta", "xai"]);
});

test("payments: Stripe only; bad webhook signatures rejected; crypto stays off even if configured", async () => {
  const s = await setup({
    STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_x", STRIPE_PRICE_PRO: "price_x",
    BTCPAY_URL: "https://pay.example", BTCPAY_STORE_ID: "s", BTCPAY_API_KEY: "k", BTCPAY_WEBHOOK_SECRET: "w",
  });
  const hook = await s.ob.req("/api/billing/webhook/stripe", { noHeader: true, raw: "{}", headers: { "stripe-signature": "t=1,v1=bad" } });
  assert.equal(hook.status, 400);
  const crypto = await s.ob.req("/api/billing/webhook/btcpay", { noHeader: true, raw: "{}", headers: { "btcpay-sig": "sha256=00" } });
  assert.equal(crypto.status, 404);
  assert.deepEqual((await s.ob.req("/api/me")).json.processors, ["stripe"]);
  const alice = await member(s, 2, "Alice");
  assert.equal((await alice.req("/api/billing/checkout", { body: { processor: "btcpay" } })).status, 400);
  // without Stripe settings nothing is offered
  const off = await setup();
  assert.deepEqual((await off.ob.req("/api/me")).json.processors, []);
});

test("paste mode adds an outside answer to the conversation", async () => {
  const s = await setup();
  assert.equal((await s.ob.req("/api/paste", { body: { room: "private", source: "ChatGPT", text: "pasted answer" } })).status, 200);
  const posts = (await s.ob.req("/api/posts?room=private")).json.posts;
  assert.equal(posts[0].author, "ChatGPT (pasted)");
});

// ---------- uploads, GitHub import, clearer failures ----------
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("attached text files and images reach every model; later turns keep the text but not the image", async () => {
  const s = await setup();
  const providers = [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }];
  const attachments = [{ name: "app.ts", mime: "text/plain", data: "export const x = 1;" }, { name: "shot.png", mime: "image/png", data: PNG_1PX }];
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "what's wrong?", requestId: uuid(), providers, attachments } });
  assert.deepEqual(r.json.results.map((x: any) => x.ok), [true, true]);
  const oa = s.calls.find((c) => c.url.includes("/responses"))!.body;
  const last = oa.input[oa.input.length - 1];
  assert.equal(last.content[1].type, "input_image");
  assert.match(last.content[1].image_url, /^data:image\/png;base64,/);
  assert.match(last.content[0].text, /\[Attached file: app\.ts\][\s\S]*export const x = 1;/);
  assert.match(oa.instructions, /This question was sent to: GPT, Claude\./);
  const an = s.calls.find((c) => c.url.includes("/messages"))!.body;
  assert.equal(an.messages.at(-1).content[0].type, "image");
  assert.equal(an.messages.at(-1).content[0].source.media_type, "image/png");

  await s.ob.req("/api/ask", { body: { room: "private", prompt: "and now?", requestId: uuid(), providers: [providers[0]] } });
  const oa2 = s.calls.filter((c) => c.url.includes("/responses")).at(-1)!.body;
  const flat = JSON.stringify(oa2.input);
  assert.match(flat, /export const x = 1;/);
  assert.match(flat, /Image attached earlier: shot\.png/);
  assert.doesNotMatch(flat, /input_image/);
});

test("attachments: listed with posts, served only to people who can see the room", async () => {
  const s = await setup();
  await s.ob.req("/api/ask", { body: { room: "private", prompt: "see pic", requestId: uuid(), providers: [{ id: "openai", model: "m1" }], attachments: [{ name: "shot.png", mime: "image/png", data: PNG_1PX }, { name: "notes.md", mime: "text/markdown", data: "# hi" }] } });
  const posts = (await s.ob.req("/api/posts?room=private")).json;
  assert.equal(posts.attachments.length, 2);
  assert.equal(posts.attachments[0].data, undefined);
  const img = posts.attachments.find((a: any) => a.kind === "image");
  const got = await s.ob.req(`/api/file/${img.id}`, { noHeader: true });
  assert.equal(got.res.headers.get("content-type"), "image/png");
  assert.match(got.res.headers.get("content-security-policy") ?? "", /sandbox/);
  const alice = await member(s, 3, "Alice");
  assert.equal((await alice.req(`/api/file/${img.id}`, { noHeader: true })).status, 404);
  const anon = new Browser(s.env, s.deps);
  assert.equal((await anon.req(`/api/file/${img.id}`, { noHeader: true })).status, 401);
  const txt = posts.attachments.find((a: any) => a.kind === "text");
  const t = await s.ob.req(`/api/file/${txt.id}`, { noHeader: true });
  assert.match(t.res.headers.get("content-type") ?? "", /^text\/plain/);
});

test("bad uploads are refused before any model is called", async () => {
  const s = await setup();
  const base = { room: "private", prompt: "x", providers: [{ id: "openai", model: "m1" }] };
  const tooMany = Array.from({ length: 7 }, (_, i) => ({ name: `f${i}.txt`, mime: "text/plain", data: "a" }));
  assert.equal((await s.ob.req("/api/ask", { body: { ...base, requestId: uuid(), attachments: tooMany } })).status, 400);
  assert.equal((await s.ob.req("/api/ask", { body: { ...base, requestId: uuid(), attachments: [{ name: "b.bin", mime: "application/octet-stream", data: "a\u0000b" }] } })).status, 400);
  assert.equal((await s.ob.req("/api/ask", { body: { ...base, requestId: uuid(), attachments: [{ name: "big.png", mime: "image/png", data: "A".repeat(1_400_004) }] } })).status, 400);
  assert.equal((await s.ob.req("/api/ask", { body: { ...base, requestId: uuid(), attachments: [{ name: "x.png", mime: "image/png", data: "not base64!" }] } })).status, 400);
  assert.equal(s.calls.filter((c) => c.url.includes("/responses")).length, 0);
});

test("out-of-credits errors explain what to do; models don't echo their own name tag", async () => {
  const s = await setup();
  globalThis.__credits429 = true;
  globalThis.__labelled = true;
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }] } });
  globalThis.__credits429 = false;
  globalThis.__labelled = false;
  assert.match(r.json.results[0].message, /out of credits or over its quota[\s\S]*platform\.openai\.com/);
  assert.equal(r.json.results[1].text, "claude says hi");
});

test("GitHub import: public file links only", async () => {
  assert.equal(githubRawUrl("https://github.com/FrosTether/frost-qore/blob/main/README.md"), "https://raw.githubusercontent.com/FrosTether/frost-qore/main/README.md");
  assert.equal(githubRawUrl("github.com/a/b/blob/main/src/x.ts"), "https://raw.githubusercontent.com/a/b/main/src/x.ts");
  for (const bad of ["https://evil.com/a/b/blob/main/x", "https://github.com/a/b/tree/main/x", "https://github.com/a/../blob/main/x", "http://github.com/a/b/blob/main/x", "https://user:pw@github.com/a/b/blob/main/x"]) assert.equal(githubRawUrl(bad), null, bad);
  const s = await setup();
  const ok = await s.ob.req("/api/import/github", { body: { url: "https://github.com/FrosTether/frost-qore/blob/main/README.md" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.name, "README.md");
  assert.match(ok.json.text, /frost-qore/);
  assert.equal((await s.ob.req("/api/import/github", { body: { url: "https://example.com/x" } })).status, 400);
});

test("installable app: manifest, service worker, icons; Android app link only when configured", async () => {
  const s = await setup();
  const page = await s.ob.req("/");
  assert.match(page.res.headers.get("content-security-policy") ?? "", /manifest-src 'self'; worker-src 'self'/);
  const m = await s.ob.req("/manifest.webmanifest", { noHeader: true });
  assert.equal(m.res.headers.get("content-type"), "application/manifest+json");
  const sw = await s.ob.req("/sw.js", { noHeader: true });
  assert.equal(sw.res.headers.get("service-worker-allowed"), "/");
  const icon = await s.ob.req("/icon-192.png", { noHeader: true });
  assert.equal(icon.res.headers.get("content-type"), "image/png");
  assert.equal((await s.ob.req("/.well-known/assetlinks.json", { noHeader: true })).status, 404);
  const fp = Array.from({ length: 32 }, () => "AB").join(":");
  const b = new Browser({ ...s.env, ANDROID_PACKAGE: "tech.finux.frozengpt", ANDROID_CERT_SHA256: fp.toLowerCase() }, s.deps);
  const al = await b.req("/.well-known/assetlinks.json", { noHeader: true });
  assert.equal(al.json[0].target.package_name, "tech.finux.frozengpt");
  assert.deepEqual(al.json[0].target.sha256_cert_fingerprints, [fp]);
  const bad = new Browser({ ...s.env, ANDROID_PACKAGE: "tech.finux.frozengpt", ANDROID_CERT_SHA256: "nope" }, s.deps);
  assert.equal((await bad.req("/.well-known/assetlinks.json", { noHeader: true })).status, 404);
  // Frost.It's own Android app is listed beside LibreTY's once its key is set.
  const both = new Browser({ ...s.env, ANDROID_PACKAGE: "tech.finux.frozengpt", ANDROID_CERT_SHA256: fp, ANDROID_FROSTIT_CERT_SHA256: fp }, s.deps);
  assert.deepEqual((await both.req("/.well-known/assetlinks.json", { noHeader: true })).json.map((x: any) => x.target.package_name), ["tech.finux.frozengpt", "tech.finux.frostit"]);
});

test("private chats: separate conversations, listed newest first, private to their owner, deletable", async () => {
  const s = await setup();
  const fixed = Date.now(); s.ob.deps.now = () => fixed;
  const ask = (b: Browser, room: string, prompt: string) => b.req("/api/ask", { body: { room, prompt, requestId: uuid(), providers: [{ id: "anthropic", model: "m1" }] } });
  const a = "chat:" + "a".repeat(16), b = "chat:" + "b".repeat(16);
  assert.equal((await ask(s.ob, a, "first chat question")).status, 200);
  assert.equal((await ask(s.ob, b, "second chat question")).status, 200);
  assert.equal((await ask(s.ob, "chat:nothex", "x")).status, 400);
  const list = (await s.ob.req("/api/chats")).json.chats;
  assert.deepEqual(list.map((c: any) => c.title), ["second chat question", "first chat question"]);
  const inA = (await s.ob.req(`/api/posts?room=${a}`)).json.posts;
  assert.ok(inA.every((p: any) => p.room === a));
  // Someone else using the same chat id sees nothing of the owner's chat.
  const alice = await member(s, 4, "Alice");
  assert.equal((await alice.req(`/api/posts?room=${a}`)).json.posts.length, 0);
  assert.equal((await alice.req("/api/chats")).json.chats.length, 0);
  await alice.req(`/api/chats/${a}`, { method: "DELETE" });
  assert.equal((await s.ob.req(`/api/posts?room=${a}`)).json.posts.length, 2);
  // Owner deletes their own chat.
  assert.equal((await s.ob.req(`/api/chats/${a}`, { method: "DELETE" })).status, 200);
  assert.equal((await s.ob.req(`/api/posts?room=${a}`)).json.posts.length, 0);
  assert.deepEqual((await s.ob.req("/api/chats")).json.chats.map((c: any) => c.title), ["second chat question"]);
});

test("connectors: sealed, token never returned, sent to Claude and GPT as remote MCP, not to Grok", async () => {
  const s = await setup({ XAI_API_KEY: "xai-owner-key-123" });
  const ob = s.ob;
  assert.equal((await ob.req("/api/connectors/stripe", { method: "PUT", body: { url: "http://mcp.stripe.com" } })).status, 400);
  assert.equal((await ob.req("/api/connectors/stripe", { method: "PUT", body: { url: "https://127.0.0.1/mcp" } })).status, 400);
  assert.equal((await ob.req("/api/connectors/bad%20name!", { method: "PUT", body: { url: "https://mcp.stripe.com" } })).status, 400);
  assert.equal((await ob.req("/api/connectors/stripe", { method: "PUT", body: { url: "https://mcp.stripe.com", token: "rk_agent_secret_123456" } })).status, 200);
  assert.equal((await ob.req("/api/connectors/deepwiki", { method: "PUT", body: { url: "https://mcp.deepwiki.com/mcp" } })).status, 200);
  const list = await ob.req("/api/connectors");
  assert.deepEqual(list.json.connectors.map((c: any) => [c.name, c.hasToken]), [["deepwiki", false], ["stripe", true]]);
  assert.doesNotMatch(JSON.stringify(list.json), /rk_agent_secret/);
  const me = (await ob.req("/api/me")).json;
  assert.ok(!me.keys.some((k: string) => k.startsWith("mcp:")));
  assert.equal(me.wallet, undefined);

  await ob.req("/api/ask", { body: { room: "private", prompt: "my balance?", requestId: uuid(), providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "xai", model: "m1" }] } });
  const gpt = s.calls.find((c) => c.url.includes("/v1/responses"))!.body;
  assert.deepEqual(gpt.tools.find((t: any) => t.server_label === "stripe"), { type: "mcp", server_label: "stripe", server_url: "https://mcp.stripe.com/", require_approval: "never", authorization: "rk_agent_secret_123456" });
  const claude = s.calls.find((c) => c.url.includes("/v1/messages"))!.body;
  assert.deepEqual(claude.mcp_servers.map((m: any) => m.name), ["deepwiki", "stripe"]);
  assert.deepEqual(claude.tools, [{ type: "mcp_toolset", mcp_server_name: "deepwiki" }, { type: "mcp_toolset", mcp_server_name: "stripe" }]);
  const grok = s.calls.find((c) => c.url.includes("api.x.ai/v1/chat"))!.body;
  assert.equal(grok.tools, undefined);

  assert.equal((await ob.req("/api/connectors/stripe", { method: "DELETE" })).status, 200);
  assert.deepEqual((await ob.req("/api/connectors")).json.connectors.map((c: any) => c.name), ["deepwiki"]);
});

test("ChatGPT app: OAuth (DCR + PKCE, approve in app) then MCP tools ask the person's own AIs", async () => {
  const s = await setup();
  const raw = async (path: string, init: RequestInit = {}) => handle(new Request(`https://${HOST}${path}`, init), s.env, assets, s.deps);
  const prm = await (await raw("/.well-known/oauth-protected-resource")).json() as any;
  assert.equal(prm.resource, `https://${HOST}/mcp`);
  const asm = await (await raw("/.well-known/oauth-authorization-server")).json() as any;
  assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);
  // Unauthenticated MCP gets a challenge pointing at the metadata
  const un = await raw("/mcp", { method: "POST", body: "{}" });
  assert.equal(un.status, 401);
  assert.match(un.headers.get("www-authenticate") ?? "", /resource_metadata=/);
  // Only ChatGPT/Claude redirects can register
  assert.equal((await raw("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }) })).status, 400);
  const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
  const reg = await (await raw("/oauth/register", { method: "POST", body: JSON.stringify({ redirect_uris: [redirect], client_name: "ChatGPT" }) })).json() as any;
  const verifier = "v".repeat(50);
  const { pkceS256 } = await import("../lib/oauth.ts");
  const challenge = await pkceS256(verifier);
  const az = await raw(`/oauth/authorize?response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=S256&state=xyz&resource=${encodeURIComponent(`https://${HOST}/mcp`)}`);
  assert.equal(az.status, 302);
  const connect = new URL(az.headers.get("location")!, `https://${HOST}`).searchParams.get("connect")!;
  // Approve needs a signed-in session and the app header
  assert.equal((await new Browser(s.env, s.deps).req("/api/oauth/approve", { body: { connect } })).status, 401);
  assert.equal((await s.ob.req(`/api/oauth/request?connect=${encodeURIComponent(connect)}`)).json.app, "ChatGPT");
  const ap = await s.ob.req("/api/oauth/approve", { body: { connect } });
  const back = new URL(ap.json.redirect);
  assert.equal(back.origin + back.pathname, redirect);
  assert.equal(back.searchParams.get("state"), "xyz");
  const code = back.searchParams.get("code")!;
  const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
  assert.equal((await raw("/oauth/token", form({ grant_type: "authorization_code", code, code_verifier: "w".repeat(50), redirect_uri: redirect, client_id: reg.client_id }))).status, 400);
  const tok = await (await raw("/oauth/token", form({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect, client_id: reg.client_id }))).json() as any;
  assert.ok(tok.access_token && tok.refresh_token);
  // Codes are single use
  assert.equal((await raw("/oauth/token", form({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect, client_id: reg.client_id }))).status, 400);
  const refreshed = await (await raw("/oauth/token", form({ grant_type: "refresh_token", refresh_token: tok.refresh_token }))).json() as any;
  assert.ok(refreshed.access_token);

  const rpc = async (method: string, params: unknown = {}) => (await (await raw("/mcp", { method: "POST", headers: { authorization: `Bearer ${tok.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json() as any);
  assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion, "2025-06-18");
  assert.deepEqual((await rpc("tools/list")).result.tools.map((t: any) => t.name), ["ask_finux", "recent_finux_answers"]);
  const ans = await rpc("tools/call", { name: "ask_finux", arguments: { question: "hello from chatgpt", ai: "team" } });
  assert.match(ans.result.content[0].text, /claude says hi/);
  assert.match(ans.result.content[0].text, /openai says hi/);
  const recent = await rpc("tools/call", { name: "recent_finux_answers", arguments: { limit: 1 } });
  assert.match(recent.result.content[0].text, /Q: hello from chatgpt/);
  // A forged token is refused
  assert.equal((await raw("/mcp", { method: "POST", headers: { authorization: `Bearer ${tok.access_token}x` }, body: "{}" })).status, 401);
});

test("pending and revoked members cannot check out or consume someone else's invite after revocation", async () => {
  const s = await setup({ STRIPE_WEBHOOK_SECRET: uuid(), STRIPE_PAYMENT_LINK_ID: "plink_test", STRIPE_PAYMENT_LINK: "https://buy.stripe.com/demo" });
  const b = new Browser(s.env, s.deps);
  const id = await identity(1);
  await b.register(id, "Pending");
  assert.equal((await b.req("/api/billing/checkout", { body: { processor: "stripe" } })).status, 403);
  await s.ob.req("/api/admin/revoke", { body: { userId: id.userId } });
  await b.login(id);
  const invite = (await s.ob.req("/api/invites", { body: {} })).json;
  assert.equal((await b.req("/api/invites/redeem", { body: invite })).status, 400);
  assert.equal((await new Browser(s.env, s.deps).register(await identity(2), "Active", invite.token)).status, 200);
  assert.equal((await b.req("/api/me", { headers: { "x-frozen-account": s.owner.userId } })).status, 409);
});

test("credential checks reject truncated inputs, URL credentials and reflected upstream data", async () => {
  const s = await setup();
  const key = uuid(), token = uuid();
  const b = s.ob;
  const put = (key: string) => b.req("/api/keys/openai", { method: "PUT", body: { key } });
  assert.equal((await put("x".repeat(1025))).status, 400);
  assert.equal((await b.req("/api/connectors/demo", { method: "PUT", body: { url: "https://example.org/mcp?token=" + token } })).status, 400);
  assert.equal((await b.req("/api/connectors/demo", { method: "PUT", body: { url: "https://example.org/mcp", token } })).status, 200);
  b.deps.fetchImpl = async () => Response.json({ error: { message: token } }, { status: 400 });
  assert.ok(!JSON.stringify((await put(key)).json).includes(token));
  b.deps.fetchImpl = async () => Response.json({ data: [{ id: key }, { id: "m1" }], output_text: token });
  assert.deepEqual((await put(key)).json.models, ["m1"]);
  const reply = await b.req("/api/ask", { body: { requestId: uuid(), prompt: "test", providers: [{ id: "openai", model: "m1" }] } });
  assert.equal(reply.json.results[0].ok, false);
  for (const res of [reply, await b.req("/api/posts"), await b.req("/api/admin/audit")]) {
    for (const value of [key, token]) assert.ok(!JSON.stringify(res.json).includes(value));
  }
});

test("OAuth binds approval, client, redirect and resource, rotates refresh tokens and revokes the grant on reuse", async () => {
  const s = await setup();
  const b = await member(s, 1, "Alice");
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  const register = (uri: string) => b.req("/oauth/register", { body: { client_name: "Other", redirect_uris: [uri] } });
  for (const uri of ["https://claude.ai/elsewhere", redirect + "?x=1", "https://chatgpt.com:444/connector_platform_oauth_redirect"]) {
    assert.equal((await register(uri)).status, 400);
  }
  const client_id = (await register(redirect)).json.client_id;
  const { pkceS256 } = await import("../lib/oauth.ts");
  const code_verifier = "v".repeat(48);
  const resource = "https://" + HOST + "/mcp";
  const params = new URLSearchParams({ client_id, resource, response_type: "code", redirect_uri: redirect,
    code_challenge_method: "S256", code_challenge: await pkceS256(code_verifier), state: "s".repeat(550) });
  const authorize = async () => {
    const az = await b.req("/oauth/authorize?" + params);
    const connect = new URL(az.res.headers.get("location")!, resource).searchParams.get("connect");
    assert.equal((await b.req("/api/oauth/request", { body: { connect } })).json.app, "Claude");
    const approval = await b.req("/api/oauth/approve", { body: { connect } });
    assert.equal((await b.req("/api/oauth/approve", { body: { connect } })).status, 400);
    const back = new URL(approval.json.redirect);
    assert.equal(back.searchParams.get("state"), params.get("state"));
    return { grant_type: "authorization_code", code: back.searchParams.get("code"), client_id, redirect_uri: redirect, code_verifier };
  };
  const headers = { "content-type": "application/json" };
  const exchange = (body: unknown) => b.req("/oauth/token", { headers, body });
  assert.equal((await b.req("/oauth/token", { headers, raw: "{" })).status, 400);
  const grant = await authorize();
  for (const fields of [{ client_id: undefined }, { redirect_uri: undefined }, { resource: "https://invalid.example" }]) {
    assert.equal((await exchange({ ...grant, ...fields })).status, 400);
  }
  const tokens = (await exchange(grant)).json;
  const rt = { grant_type: "refresh_token", client_id, refresh_token: tokens.refresh_token };
  assert.equal((await exchange({ ...rt, client_id: "other" })).status, 400);
  const next = (await exchange(rt)).json;
  assert.ok(next.refresh_token && next.refresh_token !== tokens.refresh_token);
  const rpc = (token: string, name: string) => b.req("/mcp", { headers: { authorization: "Bearer " + token },
    body: { id: 1, method: "tools/call", params: { name, arguments: { question: "hello" } } } });
  const result = await rpc(next.access_token, "ask_finux");
  assert.equal(result.json.result.isError, true);
  assert.equal(s.calls.length, 0, "MCP never borrows owner keys");
  await s.env.DB.prepare("INSERT INTO posts (owner,room,author,body,sent,request_id,kind) VALUES (?,?,?,?,?,?,?)")
    .bind((await identity(1)).userId,"private","Alice","expired-history",1,uuid(),"question").run();
  assert.doesNotMatch(JSON.stringify((await rpc(next.access_token, "recent_finux_answers")).json), /expired-history/);
  assert.equal((await exchange(rt)).status, 400);
  assert.equal((await rpc(next.access_token, "recent_finux_answers")).status, 401);
  assert.equal((await exchange({ ...rt, refresh_token: next.refresh_token })).status, 400);
  const fresh = (await exchange(await authorize())).json;
  for (const action of ["revoke", "approve"]) await s.ob.req("/api/admin/" + action, { body: { userId: (await identity(1)).userId } });
  assert.equal((await rpc(fresh.access_token, "recent_finux_answers")).status, 401);
});

test("governor changes actual provider output caps and preserves all chain handoffs", async () => {
  const s = await setup();
  for (const governor of ["save", "full"]) {
    const r = await s.ob.req("/api/ask", { body: { prompt: "hey", requestId: uuid(), mode: "chain", governor,
      providers: [{ id: "anthropic", model: "m1" }, { id: "openai", model: "m1" }] } });
    const cap = governor === "save" ? 512 : 2000;
    assert.equal(r.json.governor.output, cap);
    assert.equal(s.calls.at(-2)?.body.max_tokens, cap);
    assert.equal(s.calls.at(-1)?.body.max_output_tokens, cap);
    assert.match(JSON.stringify(s.calls.at(-1)?.body.input), /claude says hi/);
  }
});

test("key readiness exercises storage without any provider, session or database", async () => {
  for (const vault of [undefined, "invalid", VAULT]) {
    const env = { FINUX_VAULT: vault } as Env;
    const res = await handle(new Request("https://virgo.finux.tech/health/keys"), env, assets);
    assert.equal(res.status, vault === VAULT ? 200 : 503);
    assert.deepEqual(await res.json(), { ok: vault === VAULT });
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("all nine providers save with working storage and fail before network with broken storage", async () => {
  const { db, raw } = database();
  const { ob, env, calls } = await setup({ DB: db, FINUX_VAULT: "invalid" });
  const providers = ["anthropic", "gemini", "openai", "xai", "meta", "groq", "github", "deepseek", "mistral"];
  const save = (provider: string) => ob.req("/api/keys/" + provider, { method: "PUT", body: { key: crypto.randomUUID() } });
  for (const provider of providers) assert.equal((await save(provider)).json.code, "vault_error", provider);
  assert.equal(calls.length, 0);
  env.FINUX_VAULT = VAULT;
  for (const provider of providers) assert.equal((await save(provider)).status, 200, provider);
  assert.equal(calls.length, providers.length);
  assert.equal(raw.prepare("SELECT service FROM provider_keys").all().length, providers.length);
});

test("missing or invalid vault blocks key and connector saves before provider calls", async () => {
  for (const vault of [undefined, "invalid"]) {
    const { ob, calls } = await setup({ FINUX_VAULT: vault });
    const secret = crypto.randomUUID();
    for (const result of [
      await ob.req("/api/keys/anthropic", { method: "PUT", body: { key: secret } }),
      await ob.req("/api/connectors/demo", { method: "PUT", body: { url: "https://example.org/mcp", token: secret } }),
    ]) {
      assert.equal(result.status, 503);
      assert.equal(result.json.code, "vault_error");
      assert.ok(!JSON.stringify(result.json).includes(secret));
    }
    assert.equal(calls.length, 0);
  }
});

test("key and connector replacement rolls back on audit failure and succeeds on retry", async () => {
  const { db, raw } = database();
  const { ob } = await setup({ DB: db });
  const save = (secret: string) => Promise.all([
    ob.req("/api/keys/auto", { body: { key: "sk-ant-api03-" + secret } }),
    ob.req("/api/connectors/demo", { method: "PUT", body: { url: "https://example.org/mcp", token: secret } }),
  ]);
  const stored = () => raw.prepare("SELECT service, sealed FROM provider_keys ORDER BY service").all();
  const audits = () => raw.prepare("SELECT action FROM audit_events WHERE action IN ('key.replace','connector.replace')").all();
  for (const result of await save(crypto.randomUUID())) assert.equal(result.status, 200);
  const previous = stored();
  assert.equal(previous.length, 2);
  raw.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'internal audit fault'); END");
  const replacement = crypto.randomUUID();
  for (const result of await save(replacement)) {
    assert.equal(result.status, 500);
    assert.equal(result.json.code, "db_error");
    assert.ok(!JSON.stringify(result.json).includes(replacement));
    assert.doesNotMatch(result.json.error, /internal audit fault/);
  }
  assert.deepEqual(stored(), previous);
  assert.equal(audits().length, 2);
  raw.exec("DROP TRIGGER reject_audit");
  for (const result of await save(replacement)) assert.equal(result.status, 200);
  assert.equal(audits().length, 4);
  assert.ok(stored().every((row, i) => row.sealed !== previous[i].sealed));
  assert.ok(!JSON.stringify(stored()).includes(replacement));
});

test("simple key setup: paste any key, the AI is recognised, tidied, checked and saved; mistakes get plain help", async () => {
  const s = await setup();
  const alice = await member(s, 2, "Alice");
  const auto = await alice.req("/api/keys/auto", { body: { key: '  "sk-ant-api03-alice1234567890abcd"\n' } });
  assert.equal(auto.status, 200);
  assert.equal(auto.json.provider, "anthropic");
  assert.equal(auto.json.label, "Claude");
  assert.ok(s.calls.some((c) => c.url.includes("anthropic.com/v1/models") && c.key === "sk-ant-api03-alice1234567890abcd"));
  assert.deepEqual((await alice.req("/api/keys")).json.keys, ["anthropic"]);
  // unknown key shape: asks which AI instead of guessing
  const unknown = await alice.req("/api/keys/auto", { body: { key: "LLM|mystery-key-123456" } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.code, "unknown_provider");
  // a key pasted in the wrong box is caught before it's sent anywhere
  const before = s.calls.length;
  const wrong = await alice.req("/api/keys/openai", { method: "PUT", body: { key: "AIzaSyA1234567890123456789012345678" } });
  assert.equal(wrong.json.code, "wrong_provider");
  assert.match(wrong.json.error, /Gemini key/);
  assert.equal(s.calls.length, before);
  // rejected key: plain next step, key not echoed
  const bad = await alice.req("/api/keys/openai", { method: "PUT", body: { key: "bad-key-000000" } });
  assert.equal(bad.json.code, "key_rejected");
  assert.match(bad.json.error, /didn't accept that key/);
  assert.doesNotMatch(bad.json.error, /bad-key/);
});

test("Runner: Claude plans, GPT runs it, Claude checks it and gives the final word", async () => {
  const s = await setup();
  const requestId = uuid();
  const ask = (retry = false) => s.ob.req("/api/ask", { body: { room: "private", prompt: "build it", requestId, mode: "runner", retry,
    providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }] } });
  const r = await ask();
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results.map((x: any) => [x.provider, x.ok]), [["anthropic", true], ["openai", true]]);
  assert.deepEqual(r.json.reviews.map((x: any) => [x.provider, x.ok]), [["anthropic", true]]);
  const order = s.calls.filter((c) => !c.url.endsWith("/models")).map((c) => c.url);
  assert.equal(order.length, 3);
  assert.ok(order[0].includes("anthropic") && order[1].includes("openai") && order[2].includes("anthropic"));
  const gpt = JSON.stringify(s.calls.find((c) => c.url.includes("openai.com/v1/responses"))!.body);
  assert.ok(gpt.includes("claude says hi") && gpt.includes("Carry out Claude's plan"), "GPT runs Claude's plan");
  const check = JSON.stringify(s.calls.filter((c) => c.url.includes("anthropic"))[1].body);
  assert.ok(check.includes("openai says hi") && check.includes("Check."), "Claude checks GPT's work");
  const posts = (await s.ob.req("/api/posts?room=private")).json.posts.filter((p: any) => p.request_id?.startsWith(requestId));
  assert.deepEqual(posts.filter((p: any) => p.kind !== "question").map((p: any) => [p.kind, p.author]), [["pass", "Claude"], ["pass", "GPT"], ["review", "Claude"]]);
  // Retrying doesn't call (or charge) the finished steps again.
  const before = s.calls.length;
  const again = await ask(true);
  assert.ok([...again.json.results, ...again.json.reviews].every((x: any) => x.ok && x.repeated));
  assert.equal(s.calls.length, before);
});

test("Runner needs exactly Claude and GPT", async () => {
  const s = await setup();
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), mode: "runner", providers: [{ id: "anthropic", model: "m1" }] } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Runner mode needs Claude and ChatGPT/);
});

test("AI cost page API: this month's answers per AI, signed-in only", async () => {
  const s = await setup({ MODEL_PRICES: JSON.stringify({ "openai:m1": [100, 400] }) });
  await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), mode: "team", providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }] } });
  const r = await s.ob.req("/api/usage");
  assert.equal(r.status, 200);
  assert.match(r.json.month, /^\d{4}-\d{2}$/);
  const by = Object.fromEntries(r.json.lines.map((l: any) => [l.provider, l]));
  assert.deepEqual([by.openai.calls, by.openai.inputTokens, by.openai.outputTokens], [1, 100, 50]);
  assert.equal(by.anthropic.calls, 1);
  assert.equal((await s.ob.req("/api/usage?month=2001-01")).json.lines.length, 0);
  assert.equal((await new Browser(s.env, s.deps).req("/api/usage")).status, 401);
});

test("a broken connector doesn't take the AI down: one retry without connectors", async () => {
  const s = await setup();
  assert.equal((await s.ob.req("/api/connectors/demo", { method: "PUT", body: { url: "https://example.org/mcp", token: "connector-token-123" } })).status, 200);
  const inner = s.deps.fetchImpl!;
  const seen: boolean[] = [];
  s.ob.deps.fetchImpl = async (url: any, init: any) => {
    if (String(url).includes("api.anthropic.com/v1/messages")) {
      const withMcp = String(init?.body ?? "").includes("mcp_servers");
      seen.push(withMcp);
      if (withMcp) return Response.json({ error: { message: "bad mcp" } }, { status: 400 });
    }
    return inner(url, init);
  };
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "q", requestId: uuid(), providers: [{ id: "anthropic", model: "m1" }] } });
  assert.equal(r.json.results[0].ok, true);
  assert.deepEqual(seen, [true, false]);
});

test("an invite can let several people in, shows in the invite list, and can be revoked", async () => {
  const s = await setup();
  const made = (await s.ob.req("/api/invites", { body: { days: 7, uses: 2 } })).json;
  assert.equal(made.uses, 2);
  const join = async (i: number) => (await new Browser(s.env, s.deps).register(await identity(i), `P${i}`, made.token)).json;
  const me = async (b: Browser) => (await b.req("/api/me")).json;
  const a = new Browser(s.env, s.deps); await a.register(await identity(3), "Ann", made.token);
  assert.equal((await me(a)).member, true);
  const b = new Browser(s.env, s.deps); await b.register(await identity(4), "Bo", made.token);
  assert.equal((await me(b)).member, true);
  const c = new Browser(s.env, s.deps); await c.register(await identity(5), "Cy", made.token);
  assert.notEqual((await me(c)).member, true, "only 2 seats");
  // The same person can't take two seats.
  assert.equal((await a.req("/api/invites/redeem", { body: { token: made.token } })).status, 400);
  const list = (await s.ob.req("/api/invites")).json.invites;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].uses, list[0].maxUses], [2, 2]);
  assert.match(list[0].joined, /Ann/); assert.match(list[0].joined, /Bo/);
  assert.ok(!JSON.stringify(list).includes(made.token), "the link itself isn't listed");
  const two = (await s.ob.req("/api/invites", { body: { days: 7, uses: 5 } })).json;
  const id = (await s.ob.req("/api/invites")).json.invites.find((x: any) => x.maxUses === 5).id;
  assert.equal((await s.ob.req("/api/invites/revoke", { body: { id } })).status, 200);
  const d = new Browser(s.env, s.deps); await d.register(await identity(6), "Di", two.token);
  assert.notEqual((await me(d)).member, true, "a revoked invite lets no one in");
  void join;
});

test("Frost.It: cia.finux.tech installs as its own app with its own manifest", async () => {
  const s = await setup();
  const get = async (host: string) => (await handle(new Request(`https://${host}/manifest.webmanifest`), s.env, assets, s.deps)).json() as Promise<any>;
  const it = await get("cia.finux.tech");
  assert.equal(it.name, "Frost.It");
  assert.equal(it.id, "/frostit");
  const libre = await get(HOST);
  assert.equal(libre.name, "Finux");
});

test("Frost.It: do.finux.tech is Frost.It too, and cia.finux.tech still is", async () => {
  const s = await setup();
  const get = async (host: string) => (await handle(new Request(`https://${host}/manifest.webmanifest`), s.env, assets, s.deps)).json() as Promise<any>;
  for (const host of ["do.finux.tech", "DO.finux.tech", "cia.finux.tech"]) {
    const it = await get(host);
    assert.equal(it.name, "Frost.It", host);
    assert.equal(it.id, "/frostit", host);
  }
});

test("images: Pro and owner make an image that's saved in the chat; Free is asked to upgrade", async () => {
  const s = await setup();
  const inner = s.deps.fetchImpl!;
  const png = btoa("\x89PNG fake image bytes");
  s.ob.deps.fetchImpl = async (url: any, init: any) => {
    const u = String(url);
    if (u === "https://api.openai.com/v1/models") return Response.json({ data: [{ id: "gpt-4o" }, { id: "gpt-image-1" }, { id: "dall-e-3" }] });
    if (u === "https://api.openai.com/v1/images/generations") {
      const body = JSON.parse(init.body);
      assert.equal(body.model, "gpt-image-1");
      assert.equal(body.prompt, "a frozen lake at dawn");
      return Response.json({ data: [{ b64_json: png }] });
    }
    return inner(url, init);
  };
  const requestId = uuid();
  const r = await s.ob.req("/api/images", { body: { room: "private", prompt: "a frozen lake at dawn", requestId } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.provider, r.json.model], ["openai", "gpt-image-1"]);
  const feed = (await s.ob.req("/api/posts?room=private")).json;
  assert.ok(feed.posts.some((p: any) => p.request_id === requestId && p.kind === "answer"));
  const file = feed.attachments.find((a: any) => a.request_id === requestId);
  assert.equal(file.name, "generated-1.jpg");
  const img = await handle(new Request(`https://${HOST}/api/file/${file.id}`, { headers: { cookie: s.ob.cookie } }), s.env, assets, s.deps);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/jpeg");
  // The same request ID isn't made (or charged) twice.
  assert.equal((await s.ob.req("/api/images", { body: { room: "private", prompt: "a frozen lake at dawn", requestId } })).status, 409);
  const alice = await member(s, 2, "Alice");
  const free = await alice.req("/api/images", { body: { room: "private", prompt: "x", requestId: uuid() } });
  assert.equal(free.status, 402);
  assert.equal(free.json.code, "upgrade_required");
});

test("FrostWAIV: the owner's lesson pack answers as a sixth AI, free, alongside the others", async () => {
  const s = await setup();
  const alice = await member(s, 2, "Alice");
  // Before any lessons, the team sees that FrostWAIV has none. FrostWAIV on its own is free on any plan.
  const empty = await alice.req("/api/ask", { body: { room: "private", prompt: "hi", requestId: uuid(), providers: [], waiv: true, mode: "team" } });
  assert.equal(empty.status, 200);
  assert.equal(empty.json.results[0].code, "no_lessons");
  // Choosing the AIs (side by side, solo, chains) is part of Light and Pro.
  await s.env.DB.prepare(`INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, updated) VALUES (?, 'light', 'active', ?, 'stripe', ?)`)
    .bind((await identity(2)).userId, Date.now() + 86_400_000, Date.now()).run();
  // Only the owner uploads lessons.
  const pack = JSON.stringify({ format: "frostwaiv/1", lessons: [
    { q: "What is Finux?", a: "Finux is Jacob's open source ecosystem." },
    { q: "Who made FrostWAIV?", a: "Jacob T. Frost made FrostWAIV." },
  ] });
  assert.equal((await alice.req("/api/admin/waiv", { body: { text: pack } })).status, 403);
  assert.equal((await s.ob.req("/api/admin/waiv", { body: { text: "not lessons" } })).status, 400);
  const up = await s.ob.req("/api/admin/waiv", { body: { text: pack } });
  assert.deepEqual(up.json, { ok: true, lessons: 2 });
  assert.equal((await alice.req("/api/waiv")).json.lessons, 2);
  // Side by side: GPT answers on Alice's key and FrostWAIV answers from the lessons, for free.
  await alice.req("/api/keys/openai", { method: "PUT", body: { key: "sk-alice-openai-123456" } });
  const requestId = uuid();
  const r = await alice.req("/api/ask", { body: { room: "private", prompt: "what is finux", requestId, providers: [{ id: "openai", model: "m1" }], waiv: true, mode: "team" } });
  assert.deepEqual(r.json.results.map((x: any) => [x.provider, x.ok]), [["openai", true], ["frostwaiv", true]]);
  const waiv = r.json.results[1];
  assert.equal(waiv.text, "Finux is Jacob's open source ecosystem.");
  assert.equal(waiv.costCents, 0);
  const posts = (await alice.req("/api/posts?room=private")).json.posts;
  assert.ok(posts.some((p: any) => p.request_id === requestId && p.author === "FrostWAIV" && p.provider === "frostwaiv"));
  // It doesn't count toward Light's three-model limit.
  const three = await alice.req("/api/ask", { body: { room: "private", prompt: "x", requestId: uuid(), providers: [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "xai", model: "m1" }], waiv: true, mode: "team" } });
  assert.notEqual(three.status, 402);
  // Outside side by side, no lesson means FrostWAIV stays quiet.
  const quiet = await alice.req("/api/ask", { body: { room: "private", prompt: "what's the weather", requestId: uuid(), providers: [{ id: "openai", model: "m1" }], waiv: true, mode: "solo" } });
  assert.deepEqual(quiet.json.results.map((x: any) => x.provider), ["openai"]);
  // Chains leave it out.
  const chain = await alice.req("/api/ask", { body: { room: "private", prompt: "what is finux", requestId: uuid(), providers: [{ id: "openai", model: "m1" }], waiv: true, mode: "chain" } });
  assert.ok(!chain.json.results.some((x: any) => x.provider === "frostwaiv"));
});

test("membership card: members get a card number, and its QR page says whether it's valid", async () => {
  const s = await setup();
  const alice = await member(s, 2, "Alice <b>");
  const c = (await alice.req("/api/card")).json;
  assert.match(c.cardId, /^[0-9a-f]{20}$/);
  assert.equal(c.checkUrl.endsWith(`/card/${c.cardId}`), true);
  assert.equal((await alice.req("/api/card")).json.cardId, c.cardId); // stays the same
  const page = async () => handle(new Request(`https://${HOST}/card/${c.cardId}`), s.env, assets, s.deps);
  let r = await page();
  let html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /Valid member card/);
  assert.match(html, /Alice/);
  assert.doesNotMatch(html, /<b>/); // no markup from names
  const me = (await alice.req("/api/me")).json.user.id;
  await s.ob.req("/api/admin/revoke", { body: { userId: me } });
  html = await (await page()).text();
  assert.match(html, /Not a current member/);
  assert.equal((await handle(new Request(`https://${HOST}/card/${"0".repeat(20)}`), s.env, assets, s.deps)).status, 404);
});

test("side by side: one AI can answer with two or three of its models, each named and paid once", async () => {
  const s = await setup();
  const id = uuid();
  const body = { room: "private", prompt: "compare", requestId: id, mode: "team", providers: [{ id: "openai", model: "m1" }, { id: "openai", model: "m2" }, { id: "anthropic", model: "m1" }] };
  const r = await s.ob.req("/api/ask", { body });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results.map((x: any) => [x.provider, x.model, x.ok, x.label ?? null]), [["openai", "m1", true, "GPT · m1"], ["openai", "m2", true, "GPT · m2"], ["anthropic", "m1", true, null]]);
  const posts = (await s.ob.req("/api/posts?room=private")).json.posts.filter((p: any) => p.request_id === id && p.kind === "answer");
  assert.deepEqual(posts.map((p: any) => p.author).sort(), ["Claude", "GPT · m1", "GPT · m2"]);
  // Asking again doesn't call or charge again.
  const calls = s.calls.length;
  const again = await s.ob.req("/api/ask", { body });
  assert.equal(s.calls.length, calls);
  assert.ok(again.json.results.every((x: any) => x.repeated));
  // Same model twice, four from one AI, or one AI twice in a chain are refused.
  const ask = (providers: any[], mode = "team") => s.ob.req("/api/ask", { body: { room: "private", prompt: "x", requestId: uuid(), mode, providers } });
  assert.equal((await ask([{ id: "openai", model: "m1" }, { id: "openai", model: "m1" }])).status, 400);
  assert.equal((await ask(["m1", "m2", "m3", "m4"].map((model) => ({ id: "openai", model })))).status, 400);
  assert.equal((await ask([{ id: "openai", model: "m1" }, { id: "openai", model: "m2" }], "chain")).status, 400);
  // It's still one question toward the hourly limit.
  assert.equal((await s.ob.req("/api/me")).json.usage.asksLastHour, 1);
});

test("invites carry the name of who they're for, shown in the invite list", async () => {
  const s = await setup();
  const made = (await s.ob.req("/api/invites", { body: { days: 7, uses: 3, label: "  Track's End\n crew <b> " } })).json;
  assert.equal(made.label, "Track's End crew b");
  await s.ob.req("/api/invites", { body: { days: 7 } });
  const list = (await s.ob.req("/api/invites")).json.invites;
  assert.deepEqual(list.map((i: any) => i.label).sort(), ["", "Track's End crew b"]);
});

// ---------- Frozen AI: the engine that picks the AIs and merges their answers ----------
test("Frozen AI (stand-in): picks the AIs for each question and merges their answers", async () => {
  const s = await setup();
  const all = [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "gemini", model: "m1" }];
  // An easy question goes to one AI only, and nothing is merged.
  const easy = await s.ob.req("/api/ask", { body: { room: "private", prompt: "hi there", requestId: uuid(), providers: all, mode: "frozen" } });
  assert.equal(easy.status, 200);
  assert.equal(easy.json.results.length, 1);
  assert.equal(easy.json.frozen.by, "stand-in");
  assert.deepEqual(easy.json.reviews, []);
  // A code question goes to two, and Frozen AI's merged answer is the final word.
  // Gemini has no key on this account, so Frozen AI passes over it.
  const requestId = uuid();
  const code = await s.ob.req("/api/ask", { body: { room: "private", prompt: "debug this python code", requestId, providers: all, mode: "frozen" } });
  assert.deepEqual(code.json.frozen.picked, ["openai", "anthropic"]);
  assert.deepEqual(code.json.results.map((x: any) => [x.provider, x.ok]), [["openai", true], ["anthropic", true]]);
  assert.equal(code.json.reviews.length, 1);
  assert.equal(code.json.reviews[0].label, "Frozen AI · via GPT");
  const posts = (await s.ob.req("/api/posts?room=private")).json.posts;
  assert.ok(posts.some((p: any) => p.request_id === `${requestId}:review` && p.author === "Frozen AI · via GPT" && p.kind === "review"));
  // The same question again goes to the same AIs and isn't paid twice.
  const before = s.calls.length;
  const again = await s.ob.req("/api/ask", { body: { room: "private", prompt: "debug this python code", requestId, providers: all, mode: "frozen" } });
  assert.deepEqual(again.json.frozen.picked, ["openai", "anthropic"]);
  assert.equal(s.calls.length, before);
});

test("Frozen AI learns from each person's own 👍 and 👎, sealed and private", async () => {
  const s = await setup();
  const all = [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }];
  const ask = (prompt: string) => s.ob.req("/api/ask", { body: { room: "private", prompt, requestId: uuid(), providers: all, mode: "frozen" } });
  // Writing goes to Claude first out of the box.
  const first = await ask("rewrite my message");
  assert.deepEqual(first.json.frozen.picked, ["anthropic"]);
  // Two 👎 on Claude's writing and a 👍 on GPT's move writing over to GPT.
  const solo = (id: string, prompt: string) => s.ob.req("/api/ask", { body: { room: "private", prompt, requestId: uuid(), providers: [{ id, model: "m1" }] } });
  const c1 = (await solo("anthropic", "rewrite my message")).json.results[0].postId;
  const c2 = (await solo("anthropic", "edit this email")).json.results[0].postId;
  const g1 = (await solo("openai", "rewrite my message")).json.results[0].postId;
  assert.equal((await s.ob.req("/api/frozen/vote", { body: { postId: c1, vote: "down" } })).json.intent, "writing");
  await s.ob.req("/api/frozen/vote", { body: { postId: c2, vote: "down" } });
  await s.ob.req("/api/frozen/vote", { body: { postId: g1, vote: "up" } });
  await s.ob.req("/api/frozen/vote", { body: { postId: g1, vote: "up" } }); // voting twice counts once
  const learned = (await s.ob.req("/api/frozen")).json;
  assert.deepEqual(learned.learned.writing, { anthropic: [0, 2], openai: [1, 0] });
  const next = await ask("rewrite my message");
  assert.deepEqual(next.json.frozen.picked, ["openai"]);
  assert.match(next.json.frozen.reason, /your 👍 and 👎/);
  // Sealed at rest, and nobody else can vote on (or read) someone's private answers.
  const row = await s.env.DB.prepare(`SELECT sealed FROM frozen_learn WHERE owner=?`).bind(s.owner.userId).first<{ sealed: string }>();
  assert.ok(row && !/anthropic|writing/.test(row.sealed));
  const alice = await member(s, 2, "Alice");
  assert.equal((await alice.req("/api/frozen/vote", { body: { postId: g1, vote: "up" } })).status, 404);
  assert.deepEqual((await alice.req("/api/frozen")).json.learned, {});
  // Forget wipes it.
  await s.ob.req("/api/frozen", { method: "DELETE" });
  assert.deepEqual((await s.ob.req("/api/frozen")).json.learned, {});
});

test("Frozen AI (real server): routes and merges when FROZEN_AI_URL is set, and falls back when it's down", async () => {
  const s = await setup({ FROZEN_AI_URL: "https://ai.example.test/v1", FROZEN_AI_KEY: "frozen-secret-1234" });
  const inner = s.deps.fetchImpl;
  const seen: any[] = [];
  let down = false;
  s.deps.fetchImpl = (async (url: string, init: any) => {
    if (!url.startsWith("https://ai.example.test/")) return inner(url, init);
    const b = JSON.parse(init.body);
    seen.push({ url, headers: init.headers, body: b });
    if (down) return new Response("{}", { status: 502 });
    const routing = b.messages[0].content.includes("router");
    // The router answers with one AI it shouldn't pick (not connected) and two it can.
    const content = routing ? 'Sure: {"use":["xai","anthropic","openai"],"reason":"needs a second view"}' : "merged by frozen";
    return Response.json({ choices: [{ message: { content } }] });
  }) as typeof fetch;
  const all = [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }];
  const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "hi", requestId: uuid(), providers: all, mode: "frozen" } });
  assert.equal(r.json.frozen.by, "frozen-ai");
  assert.deepEqual(r.json.frozen.picked, ["anthropic", "openai"]);
  assert.equal(r.json.reviews[0].label, "Frozen AI");
  assert.equal(r.json.reviews[0].text, "merged by frozen");
  assert.equal(seen[0].url, "https://ai.example.test/v1/chat/completions");
  assert.equal(seen[0].headers["x-frozen-user"], `liberty-${s.owner.userId}`);
  assert.equal(seen[0].body.frozen_no_learn, true);
  // Down: the stand-in routes, and the first picked AI writes the merge.
  down = true;
  const fallback = await s.ob.req("/api/ask", { body: { room: "private", prompt: "debug this python code", requestId: uuid(), providers: all, mode: "frozen" } });
  assert.equal(fallback.json.frozen.by, "stand-in");
  assert.match(fallback.json.reviews[0].label, /^Frozen AI · via /);
});

test("Auto: Gemini plans which AIs answer and sets their reply tokens, on the person's own Gemini key", async () => {
  const s = await setup();
  const alice = await member(s, 2, "Alice");
  await alice.req("/api/keys/openai", { method: "PUT", body: { key: "sk-alice-openai-123456" } });
  await alice.req("/api/keys/anthropic", { method: "PUT", body: { key: "sk-ant-alice-1234567" } });
  assert.equal((await alice.req("/api/keys/gemini", { method: "PUT", body: { key: "AIza-alice-gemini-12345" } })).status, 200);
  const providers = [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "gemini", model: "m1" }];
  try {
    globalThis.__plannerReply = JSON.stringify({ use: ["anthropic", "ghost"], output: 300, context: "none", merge: false, brief: "Find the bug, then show the fix.", reason: "one coder is enough" });
    const r = await alice.req("/api/ask", { body: { room: "private", prompt: "debug this python code", requestId: uuid(), providers, mode: "frozen" } });
    assert.equal(r.status, 200);
    assert.equal(r.json.frozen.by, "gemini");
    assert.deepEqual(r.json.frozen.picked, ["anthropic"]);
    assert.equal(r.json.frozen.tokens, 300);
    assert.equal(r.json.governor.output, 300);
    const plannerCall = s.calls.find((c) => c.url.includes(":generateContent") && c.body?.systemInstruction?.parts?.[0]?.text?.includes("planner for Liberty"));
    assert.equal(plannerCall?.key, "AIza-alice-gemini-12345");
    const claude = s.calls.filter((c) => c.url.includes("api.anthropic.com")).at(-1);
    assert.equal(claude?.body.max_tokens, 300);
    assert.match(claude?.body.system ?? "", /Plan from Gemini, the planner: Find the bug/);
    assert.equal(s.calls.filter((c) => c.url.includes("api.openai.com/v1/responses")).length, 0);

    // Two AIs, but Gemini says no merge: no third call.
    globalThis.__plannerReply = JSON.stringify({ use: ["openai", "anthropic"], output: 5000, context: "long", merge: false });
    const two = await alice.req("/api/ask", { body: { room: "private", prompt: "compare these two ideas", requestId: uuid(), providers, mode: "frozen" } });
    assert.deepEqual(two.json.frozen.picked, ["openai", "anthropic"]);
    assert.equal(two.json.frozen.tokens, 4096); // clamped
    assert.equal(two.json.reviews.length, 0);

    // A broken plan falls back to the Frozen AI router.
    globalThis.__plannerReply = "not json";
    const fb = await alice.req("/api/ask", { body: { room: "private", prompt: "hello there", requestId: uuid(), providers, mode: "frozen" } });
    assert.equal(fb.status, 200);
    assert.equal(fb.json.frozen.by, "stand-in");
  } finally { globalThis.__plannerReply = undefined; }
  // Never on the owner's keys for a Free account.
  assert.equal(s.calls.filter((c) => c.key === "sk-owner-openai-key" || c.key === "sk-ant-owner-key").length, 0);
});

test("Auto: with no Gemini key and no GEMINI_PLANNER_KEY, Gemini isn't called", async () => {
  const s = await setup();
  const alice = await member(s, 2, "Alice");
  await alice.req("/api/keys/openai", { method: "PUT", body: { key: "sk-alice-openai-123456" } });
  globalThis.__plannerReply = JSON.stringify({ use: ["openai"], output: 200 });
  try {
    const r = await alice.req("/api/ask", { body: { room: "private", prompt: "hi", requestId: uuid(), providers: [{ id: "openai", model: "m1" }], mode: "frozen" } });
    assert.equal(r.json.frozen.by, "stand-in");
    assert.equal(s.calls.filter((c) => c.url.includes(":generateContent")).length, 0);
  } finally { globalThis.__plannerReply = undefined; }
});

test("Auto: GEMINI_PLANNER_KEY plans for people without their own Gemini key", async () => {
  const s = await setup({ GEMINI_PLANNER_KEY: "AIza-planner-key-000" } as any);
  const alice = await member(s, 2, "Alice");
  await alice.req("/api/keys/openai", { method: "PUT", body: { key: "sk-alice-openai-123456" } });
  globalThis.__plannerReply = JSON.stringify({ use: ["openai"], output: 200, context: "short" });
  try {
    const r = await alice.req("/api/ask", { body: { room: "private", prompt: "hi", requestId: uuid(), providers: [{ id: "openai", model: "m1" }], mode: "frozen" } });
    assert.equal(r.json.frozen.by, "gemini");
    assert.equal(s.calls.find((c) => c.url.includes(":generateContent"))?.key, "AIza-planner-key-000");
    assert.equal(s.calls.filter((c) => c.url.includes("api.openai.com/v1/responses")).at(-1)?.body.max_output_tokens, 200);
  } finally { globalThis.__plannerReply = undefined; }
});

// ---------- Auto, rebuilt (Dec 30): Grok, Meta's Muse and Llama on Groq, quick lane, spread, skip failing AIs ----------
test("Auto: a quick question goes to Groq first, a code question gets a second opinion from another company", async () => {
  const s = await setup({ GROQ_API_KEY: "gsk_owner0groq0key0000000000", XAI_API_KEY: "xai-owner-key-000000", META_API_KEY: "meta-owner-key-0000" });
  const all = [{ id: "openai", model: "m1" }, { id: "anthropic", model: "m1" }, { id: "xai", model: "m1" }, { id: "meta", model: "m1" }, { id: "groq", model: "meta-llama/llama-4-maverick-17b-128e-instruct" }];
  const quick = await s.ob.req("/api/ask", { body: { room: "private", prompt: "what's the capital of Ohio?", requestId: uuid(), providers: all, mode: "frozen" } });
  assert.equal(quick.status, 200);
  assert.deepEqual(quick.json.frozen.picked, ["groq"]);
  assert.equal(quick.json.frozen.reason, "quick question, fastest AI");
  assert.equal(quick.json.results[0].text, "llama says hi");
  const groqCall = s.calls.find((c) => c.url.includes("api.groq.com"))!;
  assert.equal(groqCall.key, "gsk_owner0groq0key0000000000");
  assert.equal(groqCall.body.model, "meta-llama/llama-4-maverick-17b-128e-instruct");
  // A code question isn't "quick": GPT leads, and the second pick is from a different company.
  const code = await s.ob.req("/api/ask", { body: { room: "private", prompt: "debug this python code", requestId: uuid(), providers: all, mode: "frozen" } });
  assert.equal(code.json.frozen.picked.length, 2);
  assert.equal(code.json.frozen.picked[0], "openai");
  assert.notEqual(code.json.frozen.picked[1], "openai");
  // Grok and Muse still answer when picked by name.
  const grok = await s.ob.req("/api/ask", { body: { room: "private", prompt: "critique this plan", requestId: uuid(), providers: [{ id: "xai", model: "m1" }], mode: "solo" } });
  assert.equal(grok.json.results[0].text, "grok says hi");
});

test("Auto: an AI whose last two calls failed is skipped for a while, unless it's the only one", async () => {
  const s = await setup({ GROQ_API_KEY: "gsk_owner0groq0key0000000000" });
  const both = [{ id: "anthropic", model: "m1" }, { id: "groq", model: "m1" }];
  globalThis.__failGroq = true;
  try {
    for (let i = 0; i < 2; i++) {
      const r = await s.ob.req("/api/ask", { body: { room: "private", prompt: "hello there", requestId: uuid(), providers: both, mode: "frozen" } });
      assert.deepEqual(r.json.frozen.picked, ["groq"]);
      assert.equal(r.json.results[0].ok, false);
    }
    // Groq failed twice in a row on this account: Auto sends the next quick question to Claude.
    const next = await s.ob.req("/api/ask", { body: { room: "private", prompt: "hello there", requestId: uuid(), providers: both, mode: "frozen" } });
    assert.deepEqual(next.json.frozen.picked, ["anthropic"]);
    assert.equal(next.json.results[0].ok, true);
    // With Groq as the only AI, it's still tried.
    const only = await s.ob.req("/api/ask", { body: { room: "private", prompt: "hello there", requestId: uuid(), providers: [{ id: "groq", model: "m1" }], mode: "frozen" } });
    assert.deepEqual(only.json.frozen.picked, ["groq"]);
  } finally { globalThis.__failGroq = undefined; }
});

test("Groq keys: the key and model routes accept Groq, and model lists come back", async () => {
  const s = await setup();
  const saved = await s.ob.req("/api/keys/groq", { method: "PUT", body: { key: "gsk_member0groq0key0000000000" } });
  assert.ok([200, 204].includes(saved.status), `save status ${saved.status}`);
  const models = await s.ob.req("/api/models/groq");
  assert.equal(models.status, 200);
  assert.ok(Array.isArray(models.json.models));
});

test("Virgo Ask uses only FI, honors room access and writes each exchange once", async () => {
  const s = await setup();
  const b = await member(s, 1, "Member");
  const question = { requestId: uuid(), mode: "fi", prompt: "Who are you?", providers: [] };
  for (let i = 0; i < 2; i++) {
    const r = await b.req("/api/ask", { body: question });
    assert.equal(r.status, 200);
    assert.match(r.json.results[0].text, /DINO.*Virgo/);
  }
  assert.equal((await b.req("/api/posts?room=private")).json.posts.length, 2);
  assert.equal((await s.ob.req("/api/posts?room=private")).json.posts.length, 0);
  assert.equal((await b.req("/api/ask", { body: { ...question, room: "team:1234567890abcdef" } })).status, 403);
  assert.equal((await b.req("/api/ask", { body: { ...question, providers: [{id:"openai",model:"m1"}] } })).status, 400);
  assert.equal(s.calls.length, 0);
});

test("FI index is public on both Virgo addresses but no FI operations are public", async () => {
  const s = await setup();
  const preferred = "https://virgo.finux.tech";
  const root = "/api/fi/v1";
  for (const origin of [preferred, "https://" + HOST]) {
    const call = (path: string, init: RequestInit = {}) => handle(new Request(origin + path, init), s.env, assets, s.deps);
    for (const path of [root, root + "/"]) {
      const res = await call(path);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("vary"), "Accept");
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.has("set-cookie"), false);
      assert.deepEqual(await res.json(), {
        name: "Frozen Intelligence", version: "v1", model: "dino", streaming: false,
        base_url: origin + root, preferred_base_url: preferred + root,
        authentication: { type: "Bearer", expires_in: 300, setup_url: origin + "/chat#fi" },
        endpoints: { models: "/models", status: "/status", chat_completions: "/chat/completions" },
      });
      for (const accept of ["application/json", "text/html"]) {
        const head = await call(path, { method: "HEAD", headers: { accept } });
        assert.equal(head.status, 200);
        assert.equal(head.headers.get("content-type")?.split(";")[0], accept);
        assert.equal(await head.text(), "");
      }
      const page = await call(path + "?test=must-not-reflect", { headers: { accept: "text/html,application/xhtml+xml" } });
      assert.ok(page.headers.has("content-security-policy"));
      const html = await page.text();
      assert.ok(html.includes(preferred + root));
      assert.doesNotMatch(html, /must-not-reflect|fi_v1_|<script/);
      const post = await call(path, { method: "POST" });
      assert.equal(post.status, 405);
      assert.equal(post.headers.get("allow"), "GET, HEAD");
      assert.equal((await call(path, { headers: { authorization: "Bearer invalid", cookie: s.ob.cookie, "x-finux": "build" } })).status, 401);
    }
    for (const op of ["/models", "/status", "/chat/completions"]) {
      const res = await call(root + op, { method: op === "/chat/completions" ? "POST" : "GET" });
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("www-authenticate"), "Bearer");
    }
    assert.equal((await call("/api/fi/token", { method: "POST" })).status, 403);
    assert.equal((await call(root + "0")).status, 403);
  }
  assert.equal(s.calls.length, 0);
});

test("DINO works on Virgo, grants stay on the issuing host and admin stays behind Access", async () => {
  const s = await setup();
  const origin = "https://virgo.finux.tech";
  const root = "/api/fi/v1";
  const call = (path: string, init: RequestInit = {}) => handle(new Request(origin + path, init), s.env, assets, s.deps);
  const session = { cookie: s.ob.cookie, "x-finux": "build" };
  const res = await call("/api/fi/token", { method: "POST", headers: session });
  assert.equal(res.status, 200);
  const authorization = "Bearer " + (await res.json()).access_token;
  assert.equal((await call(root, { headers: { authorization } })).status, 200);
  const chat = await call(root + "/chat/completions", {
    method: "POST", headers: { authorization },
    body: JSON.stringify({ model: "dino", messages: [{ role: "user", content: "Who are you?" }] }),
  });
  assert.equal(chat.status, 200);
  assert.deepEqual((await chat.json()).fi, { engine: "FrostWAIV", matched: true, external: false });
  assert.equal((await s.ob.req(root + "/models", { headers: { authorization } })).status, 401);
  const legacy = await s.ob.req("/api/fi/token", { body: {} });
  const wrongHost = { ...session, authorization: "Bearer " + legacy.json.access_token };
  assert.equal((await call(root + "/status", { headers: wrongHost })).status, 401);
  const admin = await call("/admin?code=ignored");
  assert.equal(admin.status, 303);
  assert.equal(admin.headers.get("location"), "https://" + HOST + "/admin");
  assert.equal((await call("/api/admin/users", { headers: session })).status, 403);
  assert.equal((await call("/api/admin/unlock", { method: "POST", headers: session })).status, 403);
  assert.equal(s.calls.length, 0);
});

test("FI v1 client token is short-lived, session bound, FI only and never forwards a miss", async () => {
  const s = await setup();
  const root = "/api/fi/v1";
  const anonymous = new Browser(s.env, s.deps);
  assert.equal((await anonymous.req(root + "/models")).status, 401);
  assert.equal((await anonymous.req("/api/fi/token", { body: {} })).status, 401);
  const token = await s.ob.req("/api/fi/token", { body: {} });
  assert.equal(token.status, 200);
  assert.equal(token.res.headers.get("cache-control"), "no-store");
  for (const key of [s.owner.userId, token.json.access_token]) {
    const refused = await s.ob.req("/api/keys/openai", { method: "PUT", body: {key} });
    assert.equal(refused.json.code, "virgo_credential");
  }
  const client = { noHeader: true, headers: { authorization: "Bearer " + token.json.access_token } };
  assert.equal((await anonymous.req(root + "/models", client)).json.data[0].id, "dino");
  for (const path of ["/api/admin/source/status", "/api/dino/inbox", "/api/me", "/api/fi/token"]) {
    assert.equal((await anonymous.req(path, { headers: client.headers })).status, 401);
  }
  const ask = (content: string, extra = {}) => anonymous.req(root + "/chat/completions", {
    ...client, body: { model: "dino", messages: [{role:"user",content}], ...extra },
  });
  assert.match((await ask("Who are you?")).json.choices[0].message.content, /DINO/);
  assert.deepEqual((await ask("zzzzmissing327")).json.fi, { engine: "FrostWAIV", matched: false, external: false });
  assert.equal((await ask("", {stream:true})).status, 400);
  assert.equal((await ask("Hello", {model:"groq"})).status, 400);
  assert.equal((await ask("x".repeat(100_000))).status, 413);
  assert.equal((await s.ob.req("/api/posts?room=private")).json.posts.length, 0);
  assert.equal(s.calls.length, 0);
  const later = new Browser(s.env, { ...s.deps, now: () => Date.now() + 301_000 });
  assert.equal((await later.req(root + "/models", client)).status, 401);
  assert.equal((await s.ob.req("/api/auth/logout", {body:{}})).status, 200);
  assert.equal((await anonymous.req(root + "/models", client)).status, 401);
});

test("FI and DINO read the full lesson pack only when it changes", async () => {
  const s = await setup();
  const reads: string[] = [];
  const db = s.env.DB!;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => { if (/SELECT lessons\b/.test(sql)) reads.push(sql); return prepare(sql); };
  const pack = (a: string) => db.prepare("INSERT OR REPLACE INTO waiv_pack (id, lessons, count, hash, updated, updated_by) VALUES (1, ?, 1, ?, ?, 'owner')")
    .bind(JSON.stringify([{ q: "Where is the picnic?", a }]), crypto.randomUUID(), Date.now()).run();
  await pack("By the red pavilion.");
  const token = (await s.ob.req("/api/fi/token", { body: {} })).json.access_token;
  const anonymous = new Browser(s.env, s.deps);
  const ask = async () => (await anonymous.req("/api/fi/v1/chat/completions", {
    noHeader: true, headers: { authorization: "Bearer " + token },
    body: { model: "dino", messages: [{ role: "user", content: "Where is the picnic?" }] },
  })).json.choices[0].message.content;
  for (let i = 0; i < 3; i++) assert.equal(await ask(), "By the red pavilion.");
  assert.equal(reads.length, 1);
  await pack("By the blue tent.");
  assert.equal(await ask(), "By the blue tent.");
  assert.equal(await ask(), "By the blue tent.");
  assert.equal(reads.length, 2);
  assert.equal(s.calls.length, 0);
});

test("FrostBox accepts the designated Virgo session and admin copes with a receiver-sensitive fetch", async () => {
  const s = await setup();
  s.env.OWNER_USER_IDS = "other," + s.owner.userId;
  assert.equal((await s.ob.req("/api/dino/inbox")).json.code, "inbox_configuration");
  s.env.DINO_OWNER_ID = "other";
  assert.equal((await s.ob.req("/api/dino/inbox")).json.code, "inbox_account");
  s.env.DINO_OWNER_ID = " " + s.owner.userId + " ";
  assert.equal((await s.ob.req("/api/dino/inbox")).status, 200);
  s.env.GITHUB_TOKEN = uuid();
  s.deps.fetchImpl = async function(this: unknown, url: RequestInfo | URL) {
    assert.equal(this, undefined);
    return Response.json(String(url).includes("/pulls?") ? [] : {sha:"abc",workflow_runs:[]});
  };
  assert.equal((await s.ob.req("/api/admin/source/status")).status, 200);
  s.deps.fetchImpl = async () => { throw Error("private upstream data"); };
  const failed = await s.ob.req("/api/admin/source/status");
  assert.equal(failed.status, 502);
  assert.doesNotMatch(failed.json.error, /private upstream/);
  assert.equal((await s.ob.req("/api/admin/users")).status, 200);
});

test("Virgo reserves one of twelve slots for DINO and spreads choices across catalogs", async () => {
  const { virgoChoices } = await import("../src/client/virgo.ts");
  const list = virgoChoices([{ id:"a", models:Array.from({length:30}, (_,i) => "one-"+i) }, { id:"b", models:["two","two"] }]);
  assert.equal(list.length, 11);
  assert.equal(list[1].model, "two");
  assert.equal(list.filter(m=>m.id==="b").length,1);
  assert.deepEqual(virgoChoices([]), []);
});

test("Virgo's FrostQore node view reads the explorer, keeps only plain fields, and says when it's down", async () => {
  const s = await setup({ CHAIN_URL: "https://chain.example/api/chain" });
  const inner = s.deps.fetchImpl!;
  const id = "ab".repeat(32);
  let up = true;
  s.ob.deps.fetchImpl = async (url: any, init: any) => {
    if (String(url) === "https://chain.example/api/chain") {
      if (!up) return new Response("down", { status: 503 });
      return Response.json({ network: "OM-SHARED", height: 2, tip: id, issued: "26.74026740", verified: true, blocks: [
        { height: 0, id, time: 1798761600, miner: id, payout: "13.37013370", seed: "x" },
        { height: 1, id, time: 1798761900, miner: "<script>", payout: "13.37013370" },
      ] });
    }
    return inner(url, init);
  };
  s.ob.deps.now = () => Date.now() + 600_000; // past any earlier test's 15-second cache
  const r = (await s.ob.req("/api/chain")).json;
  assert.equal(r.ok, true);
  assert.deepEqual([r.network, r.height, r.issued, r.verified], ["OM-SHARED", 2, "26.74026740", true]);
  assert.deepEqual(r.blocks.map((b: any) => b.height), [1, 0]); // newest first
  assert.equal(r.blocks[0].miner, ""); // anything odd is dropped
  assert.equal(r.blocks[1].seed, undefined);
  up = false;
  s.ob.deps.now = () => Date.now() + 700_000; // past the 15-second cache
  const down = (await s.ob.req("/api/chain")).json;
  assert.equal(down.ok, false);
});
