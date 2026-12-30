// Gemini, the planner for Liberty's Auto mode (Jacob, Dec 29 2026: "make only Gemini
// dictate the tokens and plan"). For each question Gemini decides:
//   - which of the person's connected AIs answer (never more than the plan allows),
//   - how many reply tokens each gets,
//   - how much of the earlier conversation is sent,
//   - whether two answers get merged, and a short plan the answering AIs follow.
// The other AIs still do the answering. Gemini only plans and sets the budget.
//
// Key: the person's own Gemini key, the owner's GEMINI_API_KEY on the owner plan, or
// GEMINI_PLANNER_KEY when Jacob saves one (then he pays for planning calls for everyone).
// No key, or Gemini fails or times out: Auto falls back to the Frozen AI router as before.

import type { ProviderId } from "./plans.ts";
import { ADAPTERS } from "./providers.ts";
import { PROFILES, isQuick, type Candidate, type Learned } from "./frozen.ts";

export const PLANNER_LABEL = "Gemini";
export const DEFAULT_PLANNER_MODEL = "gemini-2.5-flash";
/** Reply tokens Gemini may give one answer. */
export const MIN_OUTPUT = 128;
export const MAX_OUTPUT = 4096;
/** Earlier conversation sent with the question, in characters, by Gemini's pick. */
export const CONTEXT_CHARS = { none: 0, short: 6_000, normal: 18_000, long: 48_000 } as const;
export type ContextSize = keyof typeof CONTEXT_CHARS;
const MODEL_RE = /^[A-Za-z0-9._:\/-]{1,120}$/;

export interface GeminiPlan {
  use: ProviderId[];
  output: number;
  context: ContextSize;
  merge: boolean;
  brief: string;
  reason: string;
}

export interface PlannerEnv { GEMINI_PLANNER_KEY?: string; GEMINI_PLANNER_MODEL?: string; [k: string]: unknown }

/** The model Gemini plans with: the Gemini model the person picked, else the configured one. */
export function plannerModel(env: PlannerEnv, candidates: Candidate[]): string {
  const picked = candidates.find((c) => c.id === "gemini")?.model;
  if (picked && MODEL_RE.test(picked)) return picked;
  const set = typeof env.GEMINI_PLANNER_MODEL === "string" ? env.GEMINI_PLANNER_MODEL.trim() : "";
  return MODEL_RE.test(set) ? set : DEFAULT_PLANNER_MODEL;
}

const PLANNER_PROMPT =
  "You are Gemini, the planner for Liberty, a multi-AI chat. You don't answer the question. " +
  "You decide who answers it and how big the answer may be, to give the person a good answer at the lowest cost. " +
  "Rules: use one AI unless a second view would clearly help (code, reviews, risky facts, hard comparisons). " +
  "Each AI lists what it's good at and its speed: match the question to goodAt. When quick is true, pick the fastest AI unless the person disliked it for this kind. " +
  "For a second view, pick an AI from a different company than the first. " +
  "Pick reply tokens to fit: about 150-400 for a quick fact or chat, 600-1200 for an explanation, 1500-4096 only for long code or documents. " +
  "Pick context: none if the question stands alone, short or normal if it builds on the chat, long only when it depends on a lot of earlier work. " +
  "merge is true only when two AIs answer and one combined answer would help. " +
  "brief is one to three short sentences of plan for the answering AIs (what to cover, what format), never an answer. " +
  'Reply with JSON only: {"use":["id"],"output":600,"context":"short","merge":false,"brief":"...","reason":"a few words"}.';

/** Turn Gemini's reply into a safe plan, clamped to what this account allows. Null when unusable. */
export function parsePlan(text: string, candidates: Candidate[], cap: number): GeminiPlan | null {
  let j: any;
  try { j = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const ids = new Set(candidates.map((c) => c.id));
  const use = [...new Set(Array.isArray(j.use) ? j.use : [])].filter((id): id is ProviderId => typeof id === "string" && ids.has(id as ProviderId)).slice(0, Math.max(1, cap));
  if (!use.length) return null;
  const n = Number(j.output);
  const output = Number.isFinite(n) ? Math.round(Math.min(MAX_OUTPUT, Math.max(MIN_OUTPUT, n))) : 1024;
  const context: ContextSize = typeof j.context === "string" && Object.hasOwn(CONTEXT_CHARS, j.context) ? j.context : "normal";
  const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  return { use, output, context, merge: use.length >= 2 && j.merge === true, brief: line(j.brief, 400), reason: line(j.reason, 120) };
}

/** Ask Gemini for the plan. Returns null (and the caller falls back) on any failure. */
export async function planWithGemini(a: {
  key: string; model: string; prompt: string; intent: string; candidates: Candidate[]; cap: number;
  learned: Learned; build: boolean; picture: boolean; turns: number; fetchImpl?: typeof fetch; timeoutMs?: number;
}): Promise<GeminiPlan | null> {
  const f = a.fetchImpl ?? fetch;
  const cap = Math.max(1, Math.min(a.cap, a.candidates.length));
  const ais = a.candidates.map((c) => {
    const [up, down] = a.learned.s[a.intent]?.[c.id] ?? [0, 0];
    return { id: c.id, name: ADAPTERS[c.id].label, model: c.model, goodAt: PROFILES[c.id].good, speed: PROFILES[c.id].speed, liked: up, disliked: down };
  });
  const quick = isQuick(a.prompt, a.intent, a.build, a.picture);
  const ask = { maxAIs: cap, kind: a.intent, quick, build: a.build, picture: a.picture, earlierMessages: a.turns, ais, question: a.prompt.slice(0, 4000) };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), a.timeoutMs ?? 8_000);
  try {
    const res = await f(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(a.model)}:generateContent`, {
      method: "POST", redirect: "manual", signal: ctl.signal,
      headers: { "content-type": "application/json", "x-goog-api-key": a.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: PLANNER_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: JSON.stringify(ask) }] }],
        // Room for a thinking model's reasoning plus the small JSON plan.
        generationConfig: { maxOutputTokens: 1024, temperature: 0.2, responseMimeType: "application/json" },
      }),
    });
    if (!res.ok) return null;
    const j: any = await res.json();
    const text = (j?.candidates?.[0]?.content?.parts ?? []).map((p: any) => (p?.thought ? "" : p?.text ?? "")).join("");
    if (!text || (a.key.length >= 8 && text.includes(a.key))) return null;
    return parsePlan(text, a.candidates, cap);
  } catch {
    return null;
  } finally { clearTimeout(timer); }
}

/** The plan's brief, added to the answering AIs' instructions. */
export const briefLine = (p: GeminiPlan) => (p.brief ? ` Plan from ${PLANNER_LABEL}, the planner: ${p.brief}` : "");
