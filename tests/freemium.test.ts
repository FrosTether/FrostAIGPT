import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { PLANS, resolvePlan, checkAsk, checkFeature } from "../lib/plans.ts";
import { chooseKey, claim, settle, costCents, estimateBudget } from "../lib/billing.ts";
import { ADAPTERS, ask, listModels, mergeRoles, redact, type AskInput } from "../lib/providers.ts";
import { seal, open } from "../lib/vault.ts";
import { roomAccess, siteAccess, redeemInvite, sha256Hex } from "../lib/access.ts";

// Minimal D1 shim over SQLite, running the real migration.
const d1 = () => database().db;

const ENV = {
  OWNER_USER_IDS: "jacob",
  OPENAI_API_KEY: "sk-owner-openai-000000",
  ANTHROPIC_API_KEY: "sk-ant-owner-0000000",
  MODEL_PRICES: JSON.stringify({ "openai:m1": [100, 400] }),
};
const proSub = { plan: "pro" as const, status: "active" as const, currentPeriodEnd: Date.now() + 86_400_000 };

test("owner is exempt; others default to free; lapsed Pro falls back to free", () => {
  assert.equal(resolvePlan("jacob", ENV, null).id, "owner");
  assert.equal(resolvePlan("alice", ENV, null).id, "free");
  assert.equal(resolvePlan("alice", ENV, proSub).id, "pro");
  assert.equal(resolvePlan("alice", ENV, { ...proSub, currentPeriodEnd: Date.now() - 1 }).id, "free");
  assert.equal(resolvePlan("alice", ENV, { ...proSub, status: "canceled" }).id, "free");
});

test("plan gates", () => {
  assert.equal(checkAsk(PLANS.free, ["openai", "anthropic"], { asksInLastHour: 0 }).ok, true);
  assert.equal(checkAsk(PLANS.free, ["openai", "anthropic", "xai", "gemini"], { asksInLastHour: 0 }).ok, false);
  assert.equal(checkAsk(PLANS.free, ["openai"], { crossReview: true, asksInLastHour: 0 }).ok, false);
  assert.equal(checkAsk(PLANS.free, ["openai"], { asksInLastHour: 30 }).ok, false);
  assert.equal(checkAsk(PLANS.owner, ["openai", "anthropic", "xai", "gemini", "meta"], { crossReview: true, asksInLastHour: 1e9 }).ok, true);
  assert.equal(checkFeature(PLANS.free, "deployments").ok, false);
  assert.equal(checkFeature(PLANS.free, "createTeamRoom", 0).ok, false);
  assert.equal(checkFeature(PLANS.pro, "createTeamRoom", 9).ok, true);
  assert.equal(checkFeature(PLANS.pro, "createTeamRoom", 10).ok, false);
});

test("free users never inherit the owner's env keys", async () => {
  const db = d1();
  const base = { db, env: ENV, userId: "alice", provider: "openai" as const, model: "m1", promptChars: 300, maxOutputTokens: 1000 };
  const free = await chooseKey({ ...base, plan: PLANS.free, userKey: null });
  assert.equal(free.ok, false);
  assert.equal(!free.ok && free.code, "no_key");
  const byo = await chooseKey({ ...base, plan: PLANS.free, userKey: "sk-alice-own-key" });
  assert.deepEqual(byo, { ok: true, key: "sk-alice-own-key", sponsored: false, reserveCents: 0 });
  const owner = await chooseKey({ ...base, userId: "jacob", plan: PLANS.owner, userKey: null });
  assert.equal(owner.ok && owner.key, ENV.OPENAI_API_KEY);
});

test("Pro never spends the owner's server keys, even for priced models", async () => {
  const db = d1();
  const pro = await chooseKey({ db, env: ENV, userId: "bob", plan: PLANS.pro, userKey: null, provider: "openai", model: "m1", promptChars: 3000, maxOutputTokens: 1000 });
  assert.equal(!pro.ok && pro.code, "no_key");
  const byo = await chooseKey({ db, env: ENV, userId: "bob", plan: PLANS.pro, userKey: "sk-bob", provider: "openai", model: "m1", promptChars: 3000, maxOutputTokens: 1000 });
  assert.deepEqual(byo, { ok: true, key: "sk-bob", sponsored: false, reserveCents: 0 });
});

test("sponsored budget engine (if a plan ever gets one): unpriced refused, budget enforced", async () => {
  const db = d1();
  const base = { db, env: ENV, userId: "bob", plan: { ...PLANS.pro, sponsoredCentsPerMonth: 500 }, userKey: null, promptChars: 3000, maxOutputTokens: 1000 };
  // Even a priced, positive budget must never grant a customer an env key.
  for (const plan of [base.plan, PLANS.owner]) {
    const choice = await chooseKey({ ...base, plan, provider: "openai", model: "m1" });
    assert.equal(!choice.ok && choice.code, "no_key");
  }
  const unpriced = await estimateBudget({ ...base, provider: "anthropic", model: "x" });
  assert.equal(!unpriced.ok && unpriced.code, "unpriced_model");
  const c = await estimateBudget({ ...base, provider: "openai", model: "m1" });
  assert.ok(c.ok && !('key' in c));
  assert.equal(c.ok && c.reserveCents, costCents([100, 400], 1000, 1000)); // 1 cent
  // Fill the month's budget.
  await db.prepare(`INSERT INTO usage_ledger (user_id, request_id, provider, model, sponsored, cost_cents, status, created) VALUES ('bob','old','openai','m1',1,500,'done',?)`).bind(Date.now()).run();
  const over = await estimateBudget({ ...base, provider: "openai", model: "m1" });
  assert.equal(!over.ok && over.code, "budget_exhausted");
});

test("duplicate submission claims once; concurrent claims can't overspend", async () => {
  const db = d1();
  const row = { userId: "bob", requestId: "r1", provider: "openai" as const, model: "m1", sponsored: true, reserveCents: 300, budgetCents: 500 };
  assert.deepEqual(await claim(db, row), { claimed: true });
  const dup = await claim(db, row);
  assert.equal(dup.claimed, false);
  assert.equal(!dup.claimed && dup.existing?.status, "reserved");
  const second = await claim(db, { ...row, requestId: "r2" }); // 300 + 300 > 500
  assert.equal(second.claimed, false);
  assert.equal(!second.claimed && second.existing, null);
  await settle(db, row, { ok: true, costCents: 120, postId: 7 });
  assert.deepEqual(await claim(db, { ...row, requestId: "r3" }), { claimed: true }); // 120 + 300 <= 500
  const again = await claim(db, row);
  assert.equal(!again.claimed && again.existing?.post_id, 7);
});

test("vault matches existing format and binds owner|service", async () => {
  const k = "a".repeat(64);
  const s = await seal(k, "alice", "openai", "sk-secret");
  assert.match(s, /^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
  assert.equal(atob(s.split(".")[0]).length, 12);
  assert.equal(await open(k, "alice", "openai", s), "sk-secret");
  await assert.rejects(open(k, "bob", "openai", s));
  await assert.rejects(open(k, "alice", "gemini", s));
});

test("invite-only access, team rooms, revocation", async () => {
  const db = d1();
  assert.equal(await siteAccess(db, ENV, "jacob"), true);
  assert.equal(await siteAccess(db, ENV, "carol"), false);
  await db.prepare(`INSERT INTO rooms VALUES ('r1','core','FrosTether/frost-qore','jacob',0)`).bind().run();
  await db.prepare(`INSERT INTO invites (token_hash, room_id, role, created_by, expires) VALUES (?, 'r1', 'member', 'jacob', ?)`).bind(await sha256Hex("tok"), Date.now() + 1e6).run();
  assert.equal(await redeemInvite(db, "carol", "wrong"), false);
  assert.equal(await redeemInvite(db, "carol", "tok"), true);
  assert.equal(await redeemInvite(db, "dave", "tok"), false); // single use
  assert.equal(await siteAccess(db, ENV, "carol"), true);
  assert.equal(await roomAccess(db, "carol", "team:r1"), "write");
  assert.equal(await roomAccess(db, "dave", "team:r1"), "none");
  await db.prepare(`UPDATE room_members SET revoked=? WHERE user_id='carol'`).bind(Date.now()).run();
  assert.equal(await roomAccess(db, "carol", "team:r1"), "none");
});

// ---- provider adapters, mocked transport ----
const input: AskInput = {
  model: "m",
  system: "sys",
  history: [
    { role: "assistant", text: "earlier", author: "Grok" },
    { role: "user", text: "q1" },
    { role: "user", text: "q2" },
  ],
  maxOutputTokens: 64,
};
const fixtures: Record<string, any> = {
  openai: { model: "m", output: [{ content: [{ type: "output_text", text: "hi-gpt" }] }], usage: { input_tokens: 5, output_tokens: 2 } },
  anthropic: { model: "m", content: [{ type: "text", text: "hi-claude" }], usage: { input_tokens: 5, output_tokens: 2 } },
  xai: { model: "m", choices: [{ message: { content: "hi-grok" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } },
  gemini: { candidates: [{ content: { parts: [{ text: "hi-gemini" }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } },
  meta: { model: "muse-spark-1.3", choices: [{ message: { content: "hi-muse" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } },
};

for (const p of ["openai", "anthropic", "xai", "gemini", "meta"] as const) {
  test(`${p}: request shape, auth header, parse, usage`, async () => {
    let seen: any;
    const r = await ask(p, "KEY-123456789", input, {
      fetchImpl: (async (url: string, init: any) => { seen = { url, init }; return new Response(JSON.stringify(fixtures[p])); }) as any,
    });
    assert.equal(r.text, `hi-${ADAPTERS[p].label.toLowerCase()}`);
    assert.equal(r.inputTokens, 5);
    assert.equal(r.outputTokens, 2);
    const h = seen.init.headers;
    const auth = h.authorization ?? h["x-api-key"] ?? h["x-goog-api-key"];
    assert.ok(String(auth).includes("KEY-123456789"));
    assert.ok(!seen.init.body.includes("KEY-123456789"), "key must not be in the body sent to the model");
    if (p === "anthropic" || p === "gemini") {
      const roles = p === "anthropic" ? JSON.parse(seen.init.body).messages.map((m: any) => m.role) : JSON.parse(seen.init.body).contents.map((m: any) => m.role);
      for (let i = 1; i < roles.length; i++) assert.notEqual(roles[i], roles[i - 1]);
      assert.equal(roles[0], "user");
    }
  });
}

test("retries transient errors with backoff, then succeeds", async () => {
  let n = 0;
  const r = await ask("xai", "k", input, {
    sleep: async () => {},
    fetchImpl: (async () => (++n < 3 ? new Response("{}", { status: 503 }) : new Response(JSON.stringify(fixtures.xai)))) as any,
  });
  assert.equal(n, 3);
  assert.equal(r.text, "hi-grok");
});

test("non-transient errors fail fast and never echo the key", async () => {
  let n = 0;
  const key = "sk-live-SECRETSECRETSECRET";
  await assert.rejects(
    ask("openai", key, input, {
      sleep: async () => {},
      fetchImpl: (async () => { n++; return new Response(JSON.stringify({ error: { message: `bad key ${key}` } }), { status: 401 }); }) as any,
    }),
    (e: any) => e.status === 401 && !e.message.includes("SECRETSECRET"),
  );
  assert.equal(n, 1);
});

test("timeout surfaces as a visible failure", async () => {
  await assert.rejects(
    ask("gemini", "k", input, {
      retries: 0,
      timeoutMs: 20,
      fetchImpl: ((_u: string, init: any) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error(), { name: "AbortError" }))))) as any,
    }),
    /timed out/,
  );
});

test("independent results: one provider failing doesn't affect the others", async () => {
  const f = (async (url: string) =>
    url.includes("x.ai") ? new Response("{}", { status: 400 }) : new Response(JSON.stringify(fixtures[url.includes("openai") ? "openai" : url.includes("anthropic") ? "anthropic" : "gemini"]))) as any;
  const out = await Promise.allSettled((["openai", "anthropic", "xai", "gemini"] as const).map((p) => ask(p, "k", input, { fetchImpl: f, sleep: async () => {} })));
  assert.deepEqual(out.map((o) => o.status), ["fulfilled", "fulfilled", "rejected", "fulfilled"]);
});

test("model lists come from the provider, Gemini filtered to generateContent", async () => {
  const ids = await listModels("gemini", "k", {
    fetchImpl: (async () => new Response(JSON.stringify({ models: [
      { name: "models/a", supportedGenerationMethods: ["generateContent"] },
      { name: "models/embed", supportedGenerationMethods: ["embedContent"] },
    ] }))) as any,
  });
  assert.deepEqual(ids, ["a"]);
});

test("helpers", () => {
  assert.equal(mergeRoles([{ role: "user", text: "a" }, { role: "user", text: "b" }]).length, 1);
  assert.equal(redact("x sk-abcdefgh12345678 y", []), "x sk-abcdefgh… y");
});

test("meta: Muse goes to Meta Model API with images as data URLs, and lists models", async () => {
  let seen: any;
  await ask("meta", "MUSE-KEY-12345", { ...input, history: [{ role: "user", text: "look", images: [{ mime: "image/png", data: "AAAA" }] }] }, {
    fetchImpl: (async (url: string, init: any) => { seen = { url, init }; return new Response(JSON.stringify(fixtures.meta)); }) as any,
  });
  assert.equal(seen.url, "https://api.meta.ai/v1/chat/completions");
  const body = JSON.parse(seen.init.body);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[1].content[1].image_url.url, "data:image/png;base64,AAAA");
  const ids = await listModels("meta", "k", { fetchImpl: (async () => new Response(JSON.stringify({ data: [{ id: "muse-spark-1.3" }, { id: "muse-wonder-1.0" }] }))) as any });
  assert.deepEqual(ids, ["muse-spark-1.3", "muse-wonder-1.0"]);
});

test("Pro checkout is one cent below the UBI reference and Light is unchanged", async () => {
  const { PLANS, UBI_MONTHLY_CENTS, ubiPriceCents } = await import("../lib/plans.ts");
  assert.equal(UBI_MONTHLY_CENTS, 100_000);
  assert.equal(PLANS.light.priceCents, 500);
  assert.equal(ubiPriceCents("pro"), 1300);
  assert.equal(PLANS.pro.priceCents, 1299);
  assert.equal(ubiPriceCents("pro", 120_000), 1560);
});

test("included usage: only with INCLUDED_USAGE on, only priced models, only within the plan budget", async () => {
  const db = d1();
  const on = { ...ENV, INCLUDED_USAGE: "on" };
  const base = { db, userId: "bob", userKey: null, promptChars: 3000, maxOutputTokens: 1000 };
  const pro = await chooseKey({ ...base, env: on, plan: PLANS.pro, provider: "openai", model: "m1" });
  assert.ok(pro.ok && pro.sponsored && pro.key === ENV.OPENAI_API_KEY && pro.reserveCents > 0);
  const free = await chooseKey({ ...base, env: on, plan: PLANS.free, provider: "openai", model: "m1" });
  assert.equal(!free.ok && free.code, "no_key");
  const unpriced = await chooseKey({ ...base, env: on, plan: PLANS.pro, provider: "openai", model: "not-priced" });
  assert.equal(!unpriced.ok && unpriced.code, "unpriced_model");
  await db.prepare(`INSERT INTO usage_ledger (user_id, request_id, provider, model, sponsored, cost_cents, status, created) VALUES ('bob','spent','openai','m1',1,650,'done',?)`).bind(Date.now()).run();
  const over = await chooseKey({ ...base, env: on, plan: PLANS.pro, provider: "openai", model: "m1" });
  assert.equal(!over.ok && over.code, "budget_exhausted");
  const own = await chooseKey({ ...base, env: on, plan: PLANS.pro, userKey: "sk-bob", provider: "openai", model: "m1" });
  assert.deepEqual(own, { ok: true, key: "sk-bob", sponsored: false, reserveCents: 0 });
});

test("fair use: included usage is paced across the month and unused share carries forward", async () => {
  const { pacedBudgetCents } = await import("../lib/billing.ts");
  const jan1 = Date.UTC(2027, 0, 1, 12), jan15 = Date.UTC(2027, 0, 15, 12), jan31 = Date.UTC(2027, 0, 31, 12);
  assert.equal(pacedBudgetCents(620, jan1), 20);
  assert.equal(pacedBudgetCents(620, jan15), 300);
  assert.equal(pacedBudgetCents(620, jan31), 620);
  assert.equal(pacedBudgetCents(Number.POSITIVE_INFINITY, jan1), Number.POSITIVE_INFINITY);
  const db = d1();
  const on = { ...ENV, INCLUDED_USAGE: "on" };
  const base = { db, env: on, userId: "bob", plan: PLANS.pro, userKey: null, provider: "openai" as const, model: "m1", promptChars: 3000, maxOutputTokens: 1000 };
  await db.prepare(`INSERT INTO usage_ledger (user_id, request_id, provider, model, sponsored, cost_cents, status, created) VALUES ('bob','early','openai','m1',1,21,'done',?)`).bind(jan1).run();
  const day1 = await chooseKey({ ...base, now: jan1 + 1000 });
  assert.equal(!day1.ok && day1.code, "budget_exhausted"); // day 1's share is used up
  const later = await chooseKey({ ...base, now: jan15 });
  assert.ok(later.ok && later.sponsored); // more opens up as the month goes on
});
