// Auto, rebuilt (Jacob, Dec 30): Groq (fast Llama) joins Grok and Muse, quick questions go to the
// fastest AI, a second opinion comes from another company, and failing AIs are skipped for a while.
import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { ADAPTERS, GROQ_NOT_CHAT, groqSeesImages, redact } from "../lib/providers.ts";
import { detectProvider, KEY_GUIDE } from "../lib/keyhelp.ts";
import { PROFILES, failingAIs, healthy, isQuick, rank, route, spread, type Candidate, type Learned } from "../lib/frozen.ts";
import { planWithGemini } from "../lib/gemini-plan.ts";
import { check, recommend } from "../src/client/waiv-route.ts";

const empty = (): Learned => ({ v: 1, s: {}, votes: {} });
const c = (...ids: string[]): Candidate[] => ids.map((id) => ({ id: id as any, model: id === "groq" ? "meta-llama/llama-4-maverick-17b-128e-instruct" : "m1" }));

test("Groq adapter: OpenAI-style chat, pictures only for Llama 4, chat models only", () => {
  const img = { role: "user" as const, text: "what's this?", images: [{ mime: "image/png" as const, data: "AAAA" }] };
  const vision = ADAPTERS.groq.build("gsk_x", { model: "meta-llama/llama-4-maverick-17b-128e-instruct", system: "s", history: [img], maxOutputTokens: 100 } as any);
  assert.equal(vision.url, "https://api.groq.com/openai/v1/chat/completions");
  const vb = JSON.parse(vision.init.body as string);
  assert.equal(vb.messages[0].role, "system");
  assert.equal(vb.messages[1].content[1].type, "image_url");
  const text = JSON.parse((ADAPTERS.groq.build("gsk_x", { model: "openai/gpt-oss-120b", system: "s", history: [img], maxOutputTokens: 100 } as any).init.body) as string);
  assert.equal(text.messages[1].content, "what's this?"); // gpt-oss can't see pictures: text only
  assert.equal(groqSeesImages("meta-llama/llama-4-maverick-17b-128e-instruct"), true);
  assert.equal(groqSeesImages("openai/gpt-oss-20b"), false);
  const list = ADAPTERS.groq.parseModels({ data: [
    { id: "meta-llama/llama-4-maverick-17b-128e-instruct" }, { id: "openai/gpt-oss-120b" }, { id: "whisper-large-v3" },
    { id: "meta-llama/Llama-Guard-4-12B" }, { id: "canopylabs/orpheus-v1-english" }, { id: "groq/compound" }, { id: "old", active: false },
  ] });
  assert.deepEqual(list, ["meta-llama/llama-4-maverick-17b-128e-instruct", "openai/gpt-oss-120b"]);
  assert.equal(GROQ_NOT_CHAT.test("openai/gpt-oss-safeguard-20b"), true);
  const parsed = ADAPTERS.groq.parse({ model: "llama", choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }, "llama");
  assert.deepEqual([parsed.provider, parsed.text, parsed.inputTokens, parsed.outputTokens], ["groq", "hi", 3, 1]);
});

test("Groq keys are recognised by their gsk_ prefix and never shown in errors", () => {
  assert.equal(detectProvider("gsk_abcdefghijklmnopqrstuvwxyz0123"), "groq");
  assert.equal(detectProvider("xai-abc"), "xai");
  assert.equal(KEY_GUIDE.groq.url, "https://console.groq.com/keys");
  assert.doesNotMatch(redact("bad key gsk_abcdefghijklmnopqrstuvwxyz0123", []), /qrstuvwxyz/);
});

test("the model picker prefers Meta's Llama on Groq", async () => {
  const r = await check("groq" as any, true, undefined, async () => ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "meta-llama/llama-4-maverick-17b-128e-instruct", "whisper-large-v3"]);
  assert.equal(r.model, "meta-llama/llama-4-maverick-17b-128e-instruct");
  const named = recommend([{ id: "groq" as any, state: "listed", model: "x" }, { id: "gemini", state: "listed", model: "y" }], "ask llama about this");
  assert.equal(named.pick, "groq");
});

test("quick questions: short, plain chat or ideas, no code, files or builds", () => {
  assert.equal(isQuick("what's the capital of Ohio?", "general"), true);
  assert.equal(isQuick("name ideas for a cafe", "ideas"), true);
  assert.equal(isQuick("debug this", "code"), false);
  assert.equal(isQuick("hi", "general", true), false);
  assert.equal(isQuick("hi", "general", false, true), false);
  assert.equal(isQuick("x".repeat(400), "general"), false);
  assert.equal(isQuick("look:\n```js\nx\n```", "general"), false);
});

test("rank: Groq leads quick questions; the person's 👎 can still push it down", () => {
  const cands = c("gemini", "anthropic", "groq");
  assert.equal(rank(cands, "general", empty())[0].id, "gemini");
  assert.equal(rank(cands, "general", empty(), true)[0].id, "groq");
  const disliked: Learned = { v: 1, s: { general: { groq: [0, 9] } }, votes: {} };
  assert.equal(rank(cands, "general", disliked, true)[0].id, "gemini");
});

test("spread: the second opinion comes from a different family when it can", () => {
  // Muse and Llama on Groq are both Meta's models: the second pick skips to another company.
  assert.deepEqual(spread(c("meta", "groq", "anthropic"), 2).map((x) => x.id), ["meta", "anthropic"]);
  assert.deepEqual(spread(c("meta", "groq"), 2).map((x) => x.id), ["meta", "groq"]); // nothing else to pick
  assert.deepEqual(spread(c("openai", "anthropic", "xai"), 1).map((x) => x.id), ["openai"]);
  // gpt-oss on Groq is OpenAI's model: it isn't a second opinion to GPT.
  const oss: Candidate[] = [{ id: "openai", model: "gpt-5" }, { id: "groq", model: "openai/gpt-oss-120b" }, { id: "xai", model: "grok-4" }];
  assert.deepEqual(spread(oss, 2).map((x) => x.id), ["openai", "xai"]);
});

test("route (stand-in): quick question to Groq, code to two different companies", async () => {
  const base = { env: {}, owner: "u1", maxProviders: 3, picture: false, build: false, learned: empty() };
  const q = await route({ ...base, prompt: "what's the capital of Ohio?", candidates: c("gemini", "xai", "groq") });
  assert.deepEqual(q.picks.map((p) => p.id), ["groq"]);
  assert.equal(q.reason, "quick question, fastest AI");
  const code = await route({ ...base, prompt: "debug this python code", candidates: c("openai", "gemini", "groq", "meta") });
  assert.equal(code.picks.length, 2);
  assert.equal(code.picks[0].id, "openai");
});

test("failingAIs: last two calls failed in the last 15 minutes; one success clears it", async () => {
  const { db } = database();
  const now = 10_000_000;
  const row = (req: string, provider: string, status: string, at: number) => db.prepare(
    `INSERT INTO usage_ledger (user_id, request_id, provider, model, sponsored, status, created) VALUES (?, ?, ?, 'm', 0, ?, ?)`).bind("u1", req, provider, status, at).run();
  await row("a", "groq", "failed", now - 60_000);
  await row("b", "groq", "failed", now - 30_000);
  await row("a", "xai", "failed", now - 60_000);
  await row("b", "xai", "done", now - 30_000);
  await row("c", "meta", "failed", now - 30 * 60_000);
  await row("d", "meta", "failed", now - 20 * 60_000); // too long ago to count
  const failing = await failingAIs(db, "u1", now);
  assert.deepEqual([...failing], ["groq"]);
  assert.deepEqual(healthy(c("groq", "xai"), failing).map((x) => x.id), ["xai"]);
  assert.deepEqual(healthy(c("groq"), failing).map((x) => x.id), ["groq"]); // never leaves none
  assert.deepEqual([...(await failingAIs(db, "someone-else", now))], []);
});

test("the usage ledger accepts Groq (migration 0017)", async () => {
  const { db } = database();
  await db.prepare(`INSERT INTO usage_ledger (user_id, request_id, provider, model, sponsored, status, created, input_tokens) VALUES ('u', 'r', 'groq', 'm', 0, 'done', 1, 5)`).bind().run();
  assert.equal((await db.prepare(`SELECT input_tokens AS n FROM usage_ledger WHERE provider='groq'`).bind().first<{ n: number }>())?.n, 5);
});

test("Gemini's plan sees what each AI is good at, its speed, and whether the question is quick", async () => {
  let sent: any = null;
  const fetchImpl = (async (_u: string, init: any) => {
    sent = JSON.parse(init.body);
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"use":["groq"],"output":200,"context":"none","merge":false,"brief":"","reason":"quick"}' }] } }] });
  }) as unknown as typeof fetch;
  const plan = await planWithGemini({ key: "AIza-test-key-0000000000", model: "gemini-2.5-flash", prompt: "hi there", intent: "general",
    candidates: c("gemini", "groq", "xai"), cap: 2, learned: empty(), build: false, picture: false, turns: 0, fetchImpl });
  assert.deepEqual(plan?.use, ["groq"]);
  const ask = JSON.parse(sent.contents[0].parts[0].text);
  assert.equal(ask.quick, true);
  assert.deepEqual(ask.ais.find((a: any) => a.id === "groq"), { id: "groq", name: "Groq", model: "meta-llama/llama-4-maverick-17b-128e-instruct", goodAt: PROFILES.groq.good, speed: "fastest", liked: 0, disliked: 0 });
  assert.match(sent.systemInstruction.parts[0].text, /different company/);
});
