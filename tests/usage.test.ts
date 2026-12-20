import test from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
const d1 = () => database().db as any;
import { usageReport, settle } from "../lib/billing.ts";

const JAN = Date.UTC(2027, 0, 1), FEB = Date.UTC(2027, 1, 1);
async function row(db: any, o: { req: string; provider: string; model: string; sponsored: number; status: string; cost?: number; inTok?: number | null; outTok?: number | null; at?: number }) {
  await db.prepare(`INSERT INTO usage_ledger (user_id, request_id, provider, model, sponsored, reserved_cents, cost_cents, status, created, input_tokens, output_tokens) VALUES ('u1', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`)
    .bind(o.req, o.provider, o.model, o.sponsored, o.cost ?? 0, o.status, o.at ?? JAN + 1000, o.inTok ?? null, o.outTok ?? null).run();
}

test("cost page: per-model calls, tokens, included cents and own-key estimates", async () => {
  const db = d1();
  await row(db, { req: "a", provider: "openai", model: "gpt-x", sponsored: 0, status: "done", inTok: 1_000_000, outTok: 500_000 });
  await row(db, { req: "b", provider: "openai", model: "gpt-x", sponsored: 0, status: "failed" });
  await row(db, { req: "c", provider: "anthropic", model: "claude-y", sponsored: 0, status: "done", inTok: 10, outTok: 10 });
  await row(db, { req: "d", provider: "anthropic", model: "claude-y", sponsored: 1, status: "done", cost: 7, inTok: 10, outTok: 10 });
  await row(db, { req: "e", provider: "gemini", model: "g", sponsored: 0, status: "done" }); // from before token counting
  await row(db, { req: "f", provider: "openai", model: "gpt-x", sponsored: 0, status: "done", inTok: 5, outTok: 5, at: FEB + 5 }); // next month
  const env = { MODEL_PRICES: JSON.stringify({ "openai:gpt-x": [100, 400] }) };
  const lines = await usageReport(db, env, "u1", JAN, FEB);
  const by = Object.fromEntries(lines.map((l) => [l.provider, l]));
  assert.deepEqual([by.openai.calls, by.openai.failed, by.openai.inputTokens, by.openai.outputTokens], [1, 1, 1_000_000, 500_000]);
  assert.equal(by.openai.ownKeyCents, 300); // 1M in at 100 + 0.5M out at 400 cents per M
  assert.equal(by.anthropic.calls, 2);
  assert.equal(by.anthropic.includedCents, 7);
  assert.equal(by.anthropic.ownKeyCents, null, "no price set for Claude");
  assert.equal(by.gemini.untracked, 1);
  assert.equal((await usageReport(db, env, "u2", JAN, FEB)).length, 0, "only the person's own usage");
});

test("settle saves token counts on success and none on failure", async () => {
  const db = d1();
  await row(db, { req: "a", provider: "openai", model: "m", sponsored: 0, status: "reserved" });
  await row(db, { req: "b", provider: "openai", model: "m", sponsored: 0, status: "reserved" });
  await settle(db, { userId: "u1", requestId: "a", provider: "openai" }, { ok: true, costCents: 0, postId: 1, inputTokens: 12, outputTokens: 34 });
  await settle(db, { userId: "u1", requestId: "b", provider: "openai" }, { ok: false });
  const r = (await db.prepare(`SELECT request_id, status, input_tokens, output_tokens FROM usage_ledger ORDER BY request_id`).bind().all()).results;
  assert.deepEqual(r.map((x: any) => [x.request_id, x.status, x.input_tokens, x.output_tokens]), [["a", "done", 12, 34], ["b", "failed", null, null]]);
});
