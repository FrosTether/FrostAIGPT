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
  if ((spent?.c ?? 0) + reserve > plan.sponsoredCentsPerMonth) {
    return { ok: false, code: "budget_exhausted", message: "Included usage for this month is used up. Add your own key to keep going." };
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
  outcome: { ok: true; costCents: number; postId: number } | { ok: false },
) {
  // A failed call releases its reservation (cost 0) but keeps the row, so the
  // same request ID can be retried deliberately with a fresh ID only.
  await db
    .prepare(`UPDATE usage_ledger SET status=?, cost_cents=?, post_id=? WHERE user_id=? AND request_id=? AND provider=?`)
    .bind(outcome.ok ? "done" : "failed", outcome.ok ? outcome.costCents : 0, outcome.ok ? outcome.postId : null,
      k.userId, k.requestId, k.provider)
    .run();
}
