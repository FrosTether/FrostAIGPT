// Frozen AI: the first model in Liberty. For each question it decides which of the
// person's connected AIs should answer, then merges their answers into one.
// It learns which AI suits which kind of question from that person's own 👍 / 👎,
// kept sealed per person (never pooled with anyone else's).
//
// The real Frozen AI model (github.com/FrosTether/frozen-ai) isn't online yet. Until
// FROZEN_AI_URL points at it, a local stand-in does the routing (no AI call, free)
// and the best answering AI writes the merged answer on the person's own key.

import type { ProviderId } from "./plans.ts";
import { ADAPTERS } from "./providers.ts";
import { seal, open } from "./vault.ts";
import { intentOf, ordering } from "../src/client/waiv-route.ts";
import type { D1Like } from "./billing.ts";

export const FROZEN_LABEL = "Frozen AI";
export const FROZEN_ID = "frozen";
const SERVICE = "frozen-learn"; // the sealed row's AAD service name
const MAX_VOTES_KEPT = 500;

export interface FrozenEnv {
  FINUX_VAULT?: string;
  /** OpenAI-compatible base URL of the real Frozen AI server, e.g. https://ai.finux.tech/v1. Unset = stand-in. */
  FROZEN_AI_URL?: string;
  /** Secret for that server (sent as a bearer token and as the Frozen AI vault passphrase). */
  FROZEN_AI_KEY?: string;
  /** Model name on that server, default "frozen-ai". */
  FROZEN_AI_MODEL?: string;
  [k: string]: unknown;
}

export interface Candidate { id: ProviderId; model: string }
export interface Route { picks: Candidate[]; intent: string; by: "gemini" | "frozen-ai" | "stand-in"; reason: string }

/** Per-person learning: for each kind of question, 👍 and 👎 counts per AI. */
export interface Learned { v: 1; s: Record<string, Partial<Record<ProviderId, [number, number]>>>; votes: Record<string, 1 | -1> }
const empty = (): Learned => ({ v: 1, s: {}, votes: {} });

export async function loadLearned(db: D1Like, vault: string | undefined, owner: string): Promise<Learned> {
  if (!vault) return empty();
  // If migration 0015 isn't applied yet, routing still works; it just hasn't learned anything.
  const row = await db.prepare(`SELECT sealed FROM frozen_learn WHERE owner=?`).bind(owner).first<{ sealed: string }>().catch(() => null);
  if (!row) return empty();
  try {
    const j = JSON.parse(await open(vault, owner, SERVICE, row.sealed));
    return j?.v === 1 && j.s && j.votes ? j : empty();
  } catch { return empty(); }
}

async function saveLearned(db: D1Like, vault: string, owner: string, l: Learned, now: number) {
  const keys = Object.keys(l.votes);
  if (keys.length > MAX_VOTES_KEPT) for (const k of keys.slice(0, keys.length - MAX_VOTES_KEPT)) delete l.votes[k];
  const sealed = await seal(vault, owner, SERVICE, JSON.stringify(l));
  await db.prepare(`INSERT INTO frozen_learn (owner, sealed, updated) VALUES (?, ?, ?)
                    ON CONFLICT(owner) DO UPDATE SET sealed=excluded.sealed, updated=excluded.updated`).bind(owner, sealed, now).run();
}

/** Record one 👍 or 👎 on one answer. Voting again on the same answer changes the vote. */
export async function recordVote(db: D1Like, vault: string, owner: string, postId: number, intent: string, provider: ProviderId, vote: 1 | -1, now: number): Promise<Learned> {
  const l = await loadLearned(db, vault, owner);
  const key = String(postId);
  const prev = l.votes[key];
  const row = (l.s[intent] ??= {});
  const c = (row[provider] ??= [0, 0]);
  if (prev === 1) c[0] = Math.max(0, c[0] - 1);
  if (prev === -1) c[1] = Math.max(0, c[1] - 1);
  if (vote === 1) c[0]++; else c[1]++;
  delete l.votes[key];
  l.votes[key] = vote;
  await saveLearned(db, vault, owner, l, now);
  return l;
}

/** Wipe what Frozen AI learned about this person. */
export async function forgetLearned(db: D1Like, owner: string) {
  await db.prepare(`DELETE FROM frozen_learn WHERE owner=?`).bind(owner).run();
}

// ---------- Auto, rebuilt (Jacob, Dec 30: "Add grok meta and auto should be redone also groq") ----------
// 1. Each AI has a short profile, which both routers (Frozen AI's and Gemini's planner) see.
// 2. Quick questions go to the fastest AI first (Groq), unless the person's 👎 say otherwise.
// 3. A second opinion comes from a different family, so two answers aren't the same model twice.
// 4. An AI whose last two calls on this account failed (bad key, no credits) is skipped for a while.

/** What each AI is good at, in a few words, and how fast it usually answers. */
export const PROFILES: Record<ProviderId, { good: string; speed: "fastest" | "fast" | "normal" }> = {
  anthropic: { good: "careful writing, long documents, code review", speed: "normal" },
  openai: { good: "code, step-by-step reasoning, general help", speed: "normal" },
  gemini: { good: "pictures, long context, everyday questions", speed: "fast" },
  xai: { good: "blunt critique, counterarguments, current events", speed: "fast" },
  meta: { good: "ideas and casual chat (Meta's Muse)", speed: "fast" },
  groq: { good: "very fast short answers on Meta's Llama and other open models", speed: "fastest" },
  deepseek: { good: "code and maths reasoning at low cost", speed: "normal" },
  github: { good: "code help through GitHub Models (Copilot)", speed: "normal" },
  mistral: { good: "writing and European languages", speed: "fast" },
};
/** Which family a model is from: a second opinion from the same family adds little. Groq hosts other makers' models. */
export function familyOf(c: Candidate): string {
  if (c.id !== "groq" && c.id !== "github") return c.id;
  const m = c.model.toLowerCase();
  return /llama/.test(m) ? "meta" : /gpt|o[134]-|openai/.test(m) ? "openai" : /deepseek/.test(m) ? "deepseek" : /mistral|codestral/.test(m) ? "mistral"
    : /grok/.test(m) ? "xai" : `${c.id}:${m.split("/")[0]}`;
}
/** The AI quick questions go to first. */
export const QUICK_FIRST: ProviderId = "groq";

/** A short, plain question that doesn't need a big model: a fact, a chat line, a quick idea. */
export function isQuick(prompt: string, intent: string, build = false, picture = false): boolean {
  return !build && !picture && (intent === "general" || intent === "ideas") && prompt.trim().length <= 280 && !/```|\n\s*\n/.test(prompt);
}

/** Rank the candidates for this kind of question: the built-in order, moved by the person's own votes. */
export function rank(cands: Candidate[], intent: string, l: Learned, quick = false): Candidate[] {
  const order = (ordering[intent] ?? ordering.general) as ProviderId[];
  const score = (id: ProviderId) => {
    const at = order.indexOf(id);
    // Quick questions: the fastest AI goes one above the top of the table; strong 👎 (up to -4) can still pull it down.
    const base = quick && id === QUICK_FIRST ? order.length + 1 : at < 0 ? 0 : order.length - at;
    const [up, down] = l.s[intent]?.[id] ?? [0, 0];
    return base + (4 * (up - down)) / (up + down + 2);
  };
  return cands.map((c, i) => ({ c, s: score(c.id), i })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.c);
}

/** The top n, but each extra pick from a family not already picked when one is available. */
export function spread(ranked: Candidate[], n: number): Candidate[] {
  const out: Candidate[] = [];
  for (const c of ranked) {
    if (out.length >= n) break;
    if (!out.some((p) => familyOf(p) === familyOf(c))) out.push(c);
  }
  for (const c of ranked) { if (out.length >= n) break; if (!out.includes(c)) out.push(c); }
  return out;
}

/** AIs whose last two calls on this account, in the last 15 minutes, both failed. Auto leaves them out for now. */
export async function failingAIs(db: D1Like, owner: string, now: number): Promise<Set<ProviderId>> {
  const r = await db.prepare(`SELECT provider, status FROM usage_ledger WHERE user_id=? AND created>=? ORDER BY created DESC, id DESC LIMIT 60`)
    .bind(owner, now - 15 * 60_000).all<{ provider: ProviderId; status: string }>().catch(() => ({ results: [] as { provider: ProviderId; status: string }[] }));
  const seen = new Map<ProviderId, string[]>();
  for (const row of r.results) { const s = seen.get(row.provider) ?? []; if (s.length < 2) s.push(row.status); seen.set(row.provider, s); }
  return new Set([...seen].filter(([, s]) => s.length === 2 && s.every((x) => x === "failed")).map(([id]) => id));
}

/** Leave out failing AIs, but never all of them: with nothing left, try them all again. */
export function healthy<T extends { id: ProviderId }>(cands: T[], failing: Set<ProviderId>): T[] {
  const ok = cands.filter((c) => !failing.has(c.id));
  return ok.length ? ok : cands;
}

/** How many AIs a question is worth: one for easy questions, two for harder ones. */
export function fanOut(prompt: string, intent: string, build: boolean): number {
  const hard = build || intent === "code" || intent === "critique" || prompt.length > 600 || /```/.test(prompt);
  return hard ? 2 : 1;
}

function endpoint(env: FrozenEnv): string | null {
  const u = typeof env.FROZEN_AI_URL === "string" ? env.FROZEN_AI_URL.trim().replace(/\/+$/, "") : "";
  return /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(u) ? u : null;
}

/** Ask the real Frozen AI server. It's OpenAI-compatible (frozen-ai's server.py). */
async function callFrozen(env: FrozenEnv, owner: string, system: string, user: string, maxTokens: number, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<string> {
  const base = endpoint(env);
  if (!base) throw new Error("no endpoint");
  const key = typeof env.FROZEN_AI_KEY === "string" ? env.FROZEN_AI_KEY : "";
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: "POST", redirect: "manual", signal: ctl.signal,
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}`, "x-frozen-passphrase": key } : {}),
        // One Frozen AI vault per Liberty account, never shared between people.
        "x-frozen-user": `liberty-${owner}`,
      },
      body: JSON.stringify({
        model: typeof env.FROZEN_AI_MODEL === "string" && env.FROZEN_AI_MODEL ? env.FROZEN_AI_MODEL : "frozen-ai",
        max_tokens: maxTokens,
        // Routing and merging are housekeeping: they shouldn't become memories in the vault.
        frozen_no_learn: true,
        messages: [{ role: "system", content: system }, { role: "user", content: user }],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j: any = await res.json();
    const text = j?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new Error("empty");
    if (key.length >= 8 && text.includes(key)) throw new Error("invalid");
    return text;
  } finally { clearTimeout(timer); }
}

/**
 * Decide which of the connected AIs answer this question. Frozen AI decides when it's
 * online; otherwise the stand-in uses the question's kind and the person's votes.
 * Never more than maxProviders, never an AI the person didn't connect.
 */
export async function route(a: {
  env: FrozenEnv; owner: string; prompt: string; candidates: Candidate[]; maxProviders: number;
  picture: boolean; build: boolean; learned: Learned; fetchImpl?: typeof fetch;
}): Promise<Route> {
  const intent = intentOf(a.prompt, a.picture, a.build);
  const quick = isQuick(a.prompt, intent, a.build, a.picture);
  const ranked = rank(a.candidates, intent, a.learned, quick);
  const cap = Math.max(1, Math.min(a.maxProviders, ranked.length));
  if (endpoint(a.env)) {
    try {
      const menu = ranked.map((c) => {
        const [up, down] = a.learned.s[intent]?.[c.id] ?? [0, 0];
        return { id: c.id, name: ADAPTERS[c.id].label, model: c.model, goodAt: PROFILES[c.id].good, speed: PROFILES[c.id].speed, liked: up, disliked: down };
      });
      const text = await callFrozen(a.env, a.owner,
        "You are Frozen AI, the router for Liberty. Pick which AIs should answer the question, best first, " +
        `at most ${cap}. Use one for easy questions and more only when another view would really help. ` +
        "For a quick fact or chat line, pick the fastest AI. For a second opinion, pick one from a different company. " +
        'Reply with JSON only: {"use":["id",...],"reason":"a few words"}.',
        JSON.stringify({ kind: intent, quick, ais: menu, question: a.prompt.slice(0, 2000) }), 200, 8_000, a.fetchImpl);
      const j = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
      const use: unknown[] = Array.isArray(j?.use) ? j.use : [];
      const picks = [...new Set(use)].map((id) => ranked.find((c) => c.id === id)).filter((c): c is Candidate => !!c).slice(0, cap);
      if (picks.length) return { picks, intent, by: "frozen-ai", reason: String(j?.reason ?? "").replace(/\s+/g, " ").slice(0, 120) || intent };
    } catch { /* fall back to the stand-in below */ }
  }
  const n = Math.min(cap, fanOut(a.prompt, intent, a.build));
  const voted = Object.values(a.learned.s[intent] ?? {}).some((c) => c && c[0] + c[1] > 0);
  const picks = spread(ranked, n);
  const why = quick && picks[0]?.id === QUICK_FIRST ? "quick question, fastest AI" : voted ? `${intent}, from your 👍 and 👎` : intent;
  return { picks, intent, by: "stand-in", reason: why };
}

export const MERGE_PROMPT =
  "You are Frozen AI. Several AIs answered the latest question above. Write one answer that keeps the best, " +
  "correct parts of each, fixes or drops anything wrong, and doesn't repeat itself. Don't mention the other AIs " +
  "or that this is a merge unless they disagree on something that matters; then say so in a sentence.";

/** The merged answer from the real Frozen AI server, or null when it's not online. */
export async function mergeWithFrozen(env: FrozenEnv, owner: string, prompt: string, answers: { label: string; text: string }[], maxTokens: number, fetchImpl?: typeof fetch): Promise<string | null> {
  if (!endpoint(env)) return null;
  try {
    const body = [`Question:\n${prompt.slice(0, 8000)}`, ...answers.map((x) => `Answer from ${x.label}:\n${x.text.slice(0, 20_000)}`)].join("\n\n---\n\n");
    return (await callFrozen(env, owner, MERGE_PROMPT, body, maxTokens, 90_000, fetchImpl)).trim();
  } catch { return null; }
}
