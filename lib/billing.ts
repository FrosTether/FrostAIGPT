// Only explicitly configured owner accounts can use Worker API keys.
import { ownerIds, type Plan, type ProviderId } from "./plans.ts";

interface RunResult { meta: { changes: number } }
interface Statement {
  first<T = any>(): Promise<T | null>;
  run(): Promise<RunResult>;
  all<T = any>(): Promise<{ results: T[] }>;
}
export interface D1Like {
  prepare(sql: string): { bind(...v: unknown[]): Statement };
  batch(statements: Statement[]): Promise<RunResult[]>;
}

export const ENV_KEY: Record<ProviderId, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  xai: "XAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  meta: "META_API_KEY",
  groq: "GROQ_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  github: "GITHUB_MODELS_TOKEN",
  mistral: "MISTRAL_API_KEY",
};

/** MODEL_PRICES env: {"openai:<model>": [inputCentsPerMTok, outputCentsPerMTok], ...} */
export function priceOf(env: Record<string, string | undefined>, provider: ProviderId, model: string): [number, number] | null {
  try {
    const p = JSON.parse(env.MODEL_PRICES ?? "{}")[`${provider}:${model}`];
    return Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && n >= 0) ? [p[0], p[1]] : null;
  } catch {
    return null;
  }
}

export function costCents(price: [number, number], inTok: number, outTok: number): number {
  return Math.ceil((inTok * price[0] + outTok * price[1]) / 1_000_000);
}

export type KeyChoice =
  | { ok: true; key: string; sponsored: boolean; reserveCents: number }
  | { ok: false; code: "no_key" | "budget_exhausted" | "unpriced_model"; message: string };

export function monthStart(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/**
 * Fair use (Jacob, Dec 29): included usage is paced across the month, so by any day
 * a person may have spent at most that day's share of their monthly budget. What they
 * don't use carries forward, and nobody can use up a month on day one.
 */
export function pacedBudgetCents(monthlyCents: number, now = Date.now()): number {
  if (!Number.isFinite(monthlyCents)) return monthlyCents;
  const d = new Date(now);
  const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return Math.ceil((monthlyCents * d.getUTCDate()) / days);
}

export async function chooseKey(args: {
  db: D1Like;
  env: Record<string, string | undefined>;
  plan: Plan;
  userId: string;
  provider: ProviderId;
  model: string;
  userKey: string | null; // decrypted BYO key, if the user saved one
  promptChars: number;
  maxOutputTokens: number;
  now?: number;
}): Promise<KeyChoice> {
  const { env, plan, userId, provider } = args;
  if (args.userKey) return { ok: true, key: args.userKey, sponsored: false, reserveCents: 0 };

  const key = plan.id === "owner" && ownerIds(env).has(userId) && env[ENV_KEY[provider]];
  if (key) return { ok: true, key, sponsored: true, reserveCents: 0 };
  // Included usage (Jacob, Dec 28): Light and Pro may spend the owner's server key up to
  // their monthly budget, only on priced models, and only once INCLUDED_USAGE is "on".
  const server = env[ENV_KEY[provider]];
  if (env.INCLUDED_USAGE === "on" && plan.id !== "owner" && plan.sponsoredCentsPerMonth > 0 && server) {
    const b = await estimateBudget(args);
    if (b.ok) return { ok: true, key: server, sponsored: true, reserveCents: b.reserveCents ?? 0 };
    return { ok: false, code: b.code as "budget_exhausted" | "unpriced_model", message: b.message as string };
  }
  return { ok: false, code: "no_key", message: `Add your own ${provider} API key in Settings to use this model.` };
}

// Budget estimation is separate from credential selection. A future plan
// change must never silently grant access to the owner's credentials.
export async function estimateBudget(args: Parameters<typeof chooseKey>[0]) {
  const { db, env, plan, userId, provider, model } = args;
  const price = priceOf(env, provider, model);
  if (!price) return { ok: false, code: "unpriced_model", message: "This model isn't available on included usage. Use your own key." };

  const reserve = costCents(price, Math.ceil(args.promptChars / 3), args.maxOutputTokens);
  const spent = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN status='reserved' THEN reserved_cents ELSE cost_cents END),0) AS c
       FROM usage_ledger WHERE user_id=? AND sponsored=1 AND created>=?`,
    )
    .bind(userId, monthStart(args.now))
    .first<{ c: number }>();
  if ((spent?.c ?? 0) + reserve > pacedBudgetCents(plan.sponsoredCentsPerMonth, args.now)) {
    return { ok: false, code: "budget_exhausted", message: "You've used today's fair share of included usage. More opens up tomorrow, or add your own key to keep going." };
  }
  return { ok: true, reserveCents: reserve };
}

/**
 * Claim (user, requestId, provider) before a paid call. Returns the existing
 * row when the same request was already made, so a double-tap or retry from
 * the phone never pays twice. The budget re-check is inside the INSERT so two
 * concurrent requests can't both pass it.
 */
export async function claim(
  db: D1Like,
  row: { userId: string; requestId: string; provider: ProviderId; model: string; sponsored: boolean; reserveCents: number; budgetCents: number; now?: number },
): Promise<{ claimed: true } | { claimed: false; existing: { status: string; post_id: number | null } | null }> {
  const now = row.now ?? Date.now();
  const budget = Number.isFinite(row.budgetCents) ? row.budgetCents : 9e15;
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO usage_ledger (user_id, request_id, provider, model, sponsored, reserved_cents, cost_cents, status, created)
       SELECT ?, ?, ?, ?, ?, ?, 0, 'reserved', ?
       WHERE ?=0 OR (SELECT COALESCE(SUM(CASE WHEN status='reserved' THEN reserved_cents ELSE cost_cents END),0)
                     FROM usage_ledger WHERE user_id=? AND sponsored=1 AND created>=?) + ? <= ?`,
    )
    .bind(row.userId, row.requestId, row.provider, row.model, row.sponsored ? 1 : 0, row.reserveCents, now,
      row.sponsored ? 1 : 0, row.userId, monthStart(now), row.reserveCents, budget)
    .run();
  if (r.meta.changes === 1) return { claimed: true };
  const existing = await db
    .prepare(`SELECT status, post_id FROM usage_ledger WHERE user_id=? AND request_id=? AND provider=?`)
    .bind(row.userId, row.requestId, row.provider)
    .first<{ status: string; post_id: number | null }>();
  return { claimed: false, existing };
}

export async function settle(
  db: D1Like,
  k: { userId: string; requestId: string; provider: ProviderId },
  outcome: { ok: true; costCents: number; postId: number; inputTokens?: number | null; outputTokens?: number | null } | { ok: false },
) {
  // A failed call releases its reservation (cost 0) but keeps the row, so the
  // same request ID can be retried deliberately with a fresh ID only.
  const tok = (n: number | null | undefined) => (outcome.ok && Number.isFinite(n) && n! >= 0 ? Math.round(n!) : null);
  await db
    .prepare(`UPDATE usage_ledger SET status=?, cost_cents=?, post_id=?, input_tokens=?, output_tokens=? WHERE user_id=? AND request_id=? AND provider=?`)
    .bind(outcome.ok ? "done" : "failed", outcome.ok ? outcome.costCents : 0, outcome.ok ? outcome.postId : null,
      tok(outcome.ok ? outcome.inputTokens : null), tok(outcome.ok ? outcome.outputTokens : null),
      k.userId, k.requestId, k.provider)
    .run();
}

/** One AI's line on the cost page: calls, tokens and cost for a month. */
export interface UsageLine {
  provider: ProviderId; model: string; calls: number; failed: number;
  inputTokens: number; outputTokens: number; untracked: number;
  /** Cents charged to the plan's included usage (Finux's keys). */
  includedCents: number;
  /** Estimated cents on the person's own key, from MODEL_PRICES; null when no price is set. */
  ownKeyCents: number | null;
}

/** What each AI used and cost a person in the calendar month that starts at `from` (UTC). */
export async function usageReport(db: D1Like, env: Record<string, string | undefined>, userId: string, from: number, to: number): Promise<UsageLine[]> {
  const r = await db.prepare(
    `SELECT provider, model, sponsored,
            SUM(CASE WHEN status='done' THEN 1 ELSE 0 END) AS calls,
            SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN status='done' THEN COALESCE(input_tokens, 0) ELSE 0 END) AS inTok,
            SUM(CASE WHEN status='done' THEN COALESCE(output_tokens, 0) ELSE 0 END) AS outTok,
            SUM(CASE WHEN status='done' AND input_tokens IS NULL AND output_tokens IS NULL THEN 1 ELSE 0 END) AS untracked,
            SUM(CASE WHEN status='done' THEN cost_cents ELSE 0 END) AS cents
       FROM usage_ledger WHERE user_id=? AND created>=? AND created<? GROUP BY provider, model, sponsored`,
  ).bind(userId, from, to).all<{ provider: ProviderId; model: string; sponsored: number; calls: number; failed: number; inTok: number; outTok: number; untracked: number; cents: number }>();
  const lines = new Map<string, UsageLine>();
  for (const x of r.results ?? []) {
    const key = `${x.provider}:${x.model}`;
    const l = lines.get(key) ?? { provider: x.provider, model: x.model, calls: 0, failed: 0, inputTokens: 0, outputTokens: 0, untracked: 0, includedCents: 0, ownKeyCents: 0 };
    l.calls += x.calls ?? 0; l.failed += x.failed ?? 0; l.untracked += x.untracked ?? 0;
    l.inputTokens += x.inTok ?? 0; l.outputTokens += x.outTok ?? 0;
    if (x.sponsored) l.includedCents += x.cents ?? 0;
    else {
      const price = priceOf(env, x.provider, x.model);
      l.ownKeyCents = price && l.ownKeyCents !== null ? l.ownKeyCents + (x.inTok || x.outTok ? costCents(price, x.inTok ?? 0, x.outTok ?? 0) : 0) : (x.calls ? null : l.ownKeyCents);
    }
    lines.set(key, l);
  }
  return [...lines.values()].filter((l) => l.calls || l.failed).sort((a, b) => b.calls - a.calls);
}
