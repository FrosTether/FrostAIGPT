// Cookie, the personal assistant: its pages, its list, and asking it to save things.
import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { handle, type Env } from "../src/app.ts";
import { createSoundKey, challengeMessage, sign, b64, type Identity } from "../lib/fotr.ts";
import { parseActions, stripActions, cookiePrompt, cleanZone, reminderIcs, cookieManifest, parseHandoffs, handoffLink, handoffLabel } from "../lib/cookie.ts";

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
  const { f, state } = fakeGemini();
  const env: Env = { DB: database().db, FINUX_VAULT: VAULT, OWNER_USER_IDS: owner.userId, GEMINI_API_KEY: "gem-owner-key" };
  const deps = { fetchImpl: f };
  const ob = new Browser(env, deps);
  assert.equal((await ob.register(owner, "Jacob")).status, 200);
  return { env, deps, ob, state };
}
const uuid = () => crypto.randomUUID();

test("Cookie's page opens at /cookie, and at / on Cookie's own address", async () => {
  const { env, deps, ob } = await setup();
  const page = await ob.req("/cookie");
  assert.equal(page.status, 200);
  assert.equal(page.text, "<html>cookie</html>");
  assert.match(page.res.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  assert.equal((await ob.req("/")).text, "<html>app</html>");
  const own = new Browser(env, deps, "cookie.finux.tech");
  assert.equal((await own.req("/")).text, "<html>cookie</html>");
  assert.equal((await ob.req("/cookie.js")).text, "/*cookie js*/");
  const m = (await ob.req("/cookie.webmanifest")).json;
  assert.equal(m.id, "/cookie");
  assert.equal(m.start_url, "/cookie?source=app");
  assert.equal(m.scope, "/cookie");
  assert.equal(JSON.parse(cookieManifest(true)).start_url, "/?source=app");
});

test("Cookie's list: add, finish, edit and delete; nobody else can see or touch it", async () => {
  const { env, deps, ob } = await setup();
  const due = Date.now() + 3_600_000;
  const r = await ob.req("/api/cookie/items", { body: { kind: "reminder", body: "Call Cheryl", due } });
  assert.equal(r.status, 200);
  assert.equal(r.json.item.body, "Call Cheryl");
  assert.equal(r.json.item.due, due);
  assert.equal((await ob.req("/api/cookie/items", { body: { kind: "reminder", body: "No time" } })).status, 400);
  assert.equal((await ob.req("/api/cookie/items", { body: { kind: "note", body: "" } })).status, 400);
  assert.equal((await ob.req("/api/cookie/items", { body: { kind: "spell", body: "x" } })).status, 400);
  assert.equal((await ob.req("/api/cookie/items", { body: { kind: "todo", body: "x", due: "not a date" } })).status, 400);
  const note = (await ob.req("/api/cookie/items", { body: { kind: "note", body: "Gate code is on the fridge" } })).json.item;
  const id = r.json.item.id;
  assert.equal((await ob.req(`/api/cookie/items/${id}`, { method: "PATCH", body: { done: true } })).json.item.done, 1);
  assert.equal((await ob.req(`/api/cookie/items/${note.id}`, { method: "PATCH", body: { body: "Gate code changed" } })).json.item.body, "Gate code changed");
  const list = (await ob.req("/api/cookie/items")).json.items;
  assert.equal(list.length, 2);

  // A second person: invited, signed in, and kept out of Jacob's list.
  const inv = (await ob.req("/api/invites", { body: { days: 7 } })).json.token;
  const other = new Browser(env, deps);
  assert.equal((await other.register(await identity(1), "Sam", inv)).status, 200);
  assert.equal((await other.req("/api/cookie/items")).json.items.length, 0);
  assert.equal((await other.req(`/api/cookie/items/${note.id}`, { method: "DELETE" })).status, 404);
  assert.equal((await other.req(`/api/cookie/items/${note.id}`, { method: "PATCH", body: { body: "hijack" } })).status, 404);
  assert.equal((await ob.req(`/api/cookie/items/${note.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await ob.req("/api/cookie/items")).json.items.length, 1);
});

test("signed-out and unapproved people can't use Cookie's API", async () => {
  const { env, deps } = await setup();
  const anon = new Browser(env, deps);
  assert.equal((await anon.req("/api/cookie/items")).status, 401);
  const pending = new Browser(env, deps);
  assert.equal((await pending.register(await identity(2), "Stranger")).status, 200);
  assert.equal((await pending.req("/api/cookie/items")).status, 403);
});

test("asking Cookie: Gemini answers in Cookie's own chat, and what you ask it to save is saved", async () => {
  const { ob, state } = await setup();
  const open = (await ob.req("/api/cookie/items", { body: { kind: "todo", body: "Buy pancake mix" } })).json.item;
  state.answer = `Done. I'll remind you at 3, and I've crossed off the pancake mix.\n[[remind|2026-12-21T15:00-05:00|Call Cheryl about the schedule]]\n[[done|${open.id}]]\n[[note|]]`;
  const r = await ob.req("/api/cookie/ask", { body: { prompt: "Remind me to call Cheryl tomorrow at 3, and I bought the pancake mix", requestId: uuid(), zone: "America/New_York" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.results[0].provider, "gemini");
  assert.equal(r.json.saved.length, 1);
  assert.equal(r.json.saved[0].kind, "reminder");
  assert.equal(r.json.saved[0].due, Date.parse("2026-12-21T20:00:00Z"));
  assert.deepEqual(r.json.finished, [open.id]);
  // The system prompt is Cookie's, with their list and their local time.
  const sent = state.calls.find((c) => c.url.includes(":generateContent"))!.body;
  const sys = JSON.stringify(sent);
  assert.match(sys, /You are Cookie, Jacob's personal assistant/);
  assert.match(sys, /Buy pancake mix/);
  assert.match(sys, /EST/);
  // Cookie's chat stays out of LibreTY's chat list, and is readable as its own room.
  assert.equal((await ob.req("/api/chats")).json.chats.length, 0);
  const posts = (await ob.req("/api/posts?room=cookie")).json.posts;
  assert.equal(posts.filter((p: any) => p.kind === "question").length, 1);
  // A retry of the same question doesn't save the reminder twice.
  const again = await ob.req("/api/cookie/ask", { body: { prompt: "Remind me to call Cheryl tomorrow at 3, and I bought the pancake mix", requestId: r.json.requestId, zone: "America/New_York", retry: true } });
  assert.equal(again.json.saved.length, 0);
  const items = (await ob.req("/api/cookie/items")).json.items;
  assert.equal(items.filter((i: any) => i.kind === "reminder").length, 1);
});

test("Cookie asks people without an AI key to connect one", async () => {
  const { env, deps, ob } = await setup();
  const inv = (await ob.req("/api/invites", { body: { days: 7 } })).json.token;
  const b = new Browser(env, deps);
  assert.equal((await b.register(await identity(3), "Pat", inv)).status, 200);
  const r = await b.req("/api/cookie/ask", { body: { prompt: "hi", requestId: uuid() } });
  assert.equal(r.status, 400);
  assert.equal(r.json.code, "no_keys");
});

test("Cookie's Android app gets its own app link next to LibreTY's", async () => {
  const { env, deps } = await setup();
  const fp = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(":");
  const both = new Browser({ ...env, ANDROID_PACKAGE: "tech.finux.frozengpt", ANDROID_CERT_SHA256: fp, ANDROID_COOKIE_CERT_SHA256: fp.toLowerCase() }, deps);
  const links = (await both.req("/.well-known/assetlinks.json")).json;
  assert.deepEqual(links.map((l: any) => l.target.package_name), ["tech.finux.frozengpt", "tech.finux.cookie"]);
  const cookieOnly = new Browser({ ...env, ANDROID_COOKIE_CERT_SHA256: fp }, deps);
  assert.deepEqual((await cookieOnly.req("/.well-known/assetlinks.json")).json.map((l: any) => l.target.package_name), ["tech.finux.cookie"]);
  assert.equal((await new Browser(env, deps).req("/.well-known/assetlinks.json")).status, 404);
});

test("save lines: parsed carefully and hidden from the person", () => {
  const text = "Got it.\n[[remind|2026-12-21T09:00-05:00|Dentist]]\n[[todo|Fix the fryer timer]]\n[[remind|whenever|bad]]\n[[done|abc]]\n[[note|Grill is 375]]";
  const a = parseActions(text);
  assert.deepEqual(a.map((x) => x.type), ["remind", "todo", "note"]);
  assert.equal(stripActions(text), "Got it.");
  assert.equal(parseActions("[[todo|x]]".repeat(20)).length, 10);
  assert.equal(cleanZone("America/New_York"), "America/New_York");
  assert.equal(cleanZone("Not/AZone"), "UTC");
  assert.equal(cleanZone("../../etc"), "UTC");
  const p = cookiePrompt({ name: "Jacob", now: Date.parse("2026-12-20T13:00:00Z"), zone: "America/New_York", items: [] });
  assert.match(p, /8:00 AM EST/);
  const ics = reminderIcs({ id: 7, body: "Call, Cheryl; now", due: Date.parse("2026-12-21T20:00:00Z") }, HOST);
  assert.match(ics, /DTSTART:20261221T200000Z/);
  assert.match(ics, /SUMMARY:Call\\, Cheryl\\; now/);
});

test("phone hand-offs: parsed carefully, shown as buttons, never run by the server", async () => {
  const text = "On it.\n[[phone|alarm|07:30|Work]]\n[[phone|timer|300|Pancakes]]\n[[phone|call|+1 (419) 555-0100]]\n[[phone|alarm|25:00|bad]]";
  const h = parseHandoffs(text);
  assert.deepEqual(h.map((x) => x.kind), ["alarm", "timer", "call"]);
  assert.equal(stripActions(text), "On it.");
  assert.equal(handoffLabel(h[0]), "Set an alarm for 7:30 AM (Work)");
  assert.equal(handoffLabel(h[1]), "Start a 5 min timer (Pancakes)");
  assert.equal(handoffLink(h[2], false), "tel:+14195550100");
  assert.equal(handoffLink(h[0], false), null);
  assert.match(handoffLink(h[0], true)!, /^intent:\/\/alarm\?h=7&m=30&label=Work#Intent;scheme=cookie-handoff;package=tech\.finux\.cookie;end$/);
  assert.deepEqual(parseHandoffs("[[phone|call|call mom]] [[phone|text|5550100|on my way]] [[phone|timer|0|x]]").map((x) => x.kind), ["text"]);
  const google = parseHandoffs("[[phone|google|turn on the living room lights]]")[0];
  assert.match(handoffLink(google, true)!, /^intent:\/\/google\?q=turn\+on/);
  assert.equal(handoffLink(google, false), "https://www.google.com/search?q=turn%20on%20the%20living%20room%20lights");
  assert.equal(handoffLink(parseHandoffs("[[phone|navigate|Track's End, Milan OH]]")[0], false), "https://www.google.com/maps/dir/?api=1&destination=Track's%20End%2C%20Milan%20OH");
  assert.equal(parseHandoffs("[[phone|alarm|07:00|a]]".repeat(5)).length, 3);

  const { ob, state } = await setup();
  state.answer = "Alarm's ready for you to confirm.\n[[phone|alarm|06:15|Shift]]";
  const r = await ob.req("/api/cookie/ask", { body: { prompt: "wake me at 6:15 for my shift", requestId: uuid(), zone: "America/New_York" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.handoffs, [{ kind: "alarm", hour: 6, minute: 15, label: "Shift" }]);
  assert.equal(r.json.saved.length, 0);
});
