import { FI_ROOT, FI_LABEL, FI_MODEL, FI_GUIDE, fiDiscovery, fiAnswer, fiRequest } from "../lib/fi.ts";
import { DINO_MODEL, dinoGroqKey, dinoInbox, receiveDino, type DinoSettings } from "../lib/dinolink.ts";
import { dinoVoice } from "../lib/dino-voice.ts";
import { dinoPage } from "./dino-page.ts";
import { govern } from "../lib/governor.ts";
import { GEMINI_REVIEWER, teamReviewers } from "../lib/review.ts";
export { ADMIN_PROVIDERS } from "../lib/review.ts";
import { fit as waivFit, parse as waivParse } from "./client/waiv-fit.mjs";
import { dinoChat } from "../lib/dino-chat.ts";
// Finux request handling.
// Sign-in is by fOTR sound key: the browser signs a one-time server challenge
// with the key unlocked from the user's WAV + passphrase. The server keeps
// public keys only. Everything after sign-in runs through the freemium
// modules in ../lib in the order the handoff requires:
//   siteAccess → roomAccess → resolvePlan → checkAsk → open → chooseKey → claim → ask → save → settle

import { PLANS, resolvePlan, checkAsk, checkFeature, ownerIds, type Plan, type ProviderId, type Subscription } from "../lib/plans.ts";
import { chooseKey, pacedBudgetCents, claim, settle, priceOf, costCents, monthStart, usageReport, ENV_KEY, type D1Like } from "../lib/billing.ts";
import { ADAPTERS, ask, listModels, explainFailure, generateImage, imageModels, IMAGE_PROVIDERS, type ImageProvider, type Turn, type Img } from "../lib/providers.ts";
import { seal, open } from "../lib/vault.ts";
import { CONTEXT_CHARS, PLANNER_LABEL, briefLine, planWithGemini, plannerModel, type GeminiPlan } from "../lib/gemini-plan.ts";
import { FROZEN_ID, FROZEN_LABEL, MERGE_PROMPT, loadLearned, recordVote, forgetLearned, mergeWithFrozen, failingAIs, healthy, route as frozenRoute, type Route as FrozenRoute } from "../lib/frozen.ts";
import { intentOf } from "./client/waiv-route.ts";
import { signBlob, openBlob, pkceS256, allowedRedirect, SCOPE, CODE_MS, ACCESS_MS, REFRESH_MS, REQUEST_MS, VERIFIER_RE, CHALLENGE_RE } from "../lib/oauth.ts";
import { connectorName, connectorUrl, CONNECTOR_PREFIX, MAX_CONNECTORS, MCP_PROVIDERS, PRESETS, type Connector } from "../lib/connectors.ts";
import { siteAccess, roomAccess, redeemInvite, sha256Hex } from "../lib/access.ts";
import { handleBilling, enabledProcessors, stripePlans, type PayEnv } from "../lib/payments.ts";
import { cleanKey, detectProvider, explainKeyCheck, KEY_GUIDE } from "../lib/keyhelp.ts";
import { verify, challengeMessage, userIdFromSpki, unb64, b64 } from "../lib/fotr.ts";
import { ADMIN_ORIGIN, VIRGO_ORIGIN, APP_PATHS, isFrostItHost, frostItManifest } from "../lib/portal.ts";
import { robotsTxt, sitemapXml, aboutPage, ABOUT_CSP } from "../lib/seo.ts";
import { isCookieHost, COOKIE_PATHS, COOKIE_KINDS, COOKIE_ORDER, MAX_ITEMS, cleanBody, cleanDue, cleanZone, cookiePrompt, cookieManifest, parseActions, type CookieItem, type CookieKind } from "../lib/cookie.ts";
import { GitHub, SourceError, sourceConfig, checkChanges, status as sourceStatus, tree as sourceTree, readFile as sourceFile, propose, merge, closePull, unlockToken, checkUnlock, UNLOCK_MS } from "../lib/source.ts";

export interface Env extends PayEnv, DinoSettings {
  DB: D1Like;
  FINUX_VAULT?: string;
  OWNER_USER_IDS?: string;
  MODEL_PRICES?: string;
  ANDROID_PACKAGE?: string; // e.g. tech.finux.frozengpt
  ANDROID_CERT_SHA256?: string; // signing certificate fingerprint(s), comma-separated
  CHAIN_URL?: string; // FrostQore explorer JSON, default https://see.finux.tech/api/chain
  ANDROID_COOKIE_CERT_SHA256?: string; // Cookie's Android app (tech.finux.cookie): its signing fingerprint(s)
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  XAI_API_KEY?: string;
  GEMINI_API_KEY?: string;
  /** Optional: a Gemini key that plans Auto for everyone without their own Gemini key (the owner pays). */
  GEMINI_PLANNER_KEY?: string;
  /** Optional: the Gemini model that plans, when the person hasn't picked one. Default gemini-2.5-flash. */
  GEMINI_PLANNER_MODEL?: string;
  META_API_KEY?: string;
  GROQ_API_KEY?: string;
  GITHUB_TOKEN?: string; // owner source panel: fine-grained token for this repo only
  SOURCE_REPO?: string; // default FrosTether/FrostAIGPT
  SOURCE_BRANCH?: string; // default main
  FROZEN_AI_URL?: string; // optional: https base of the real Frozen AI server (OpenAI-compatible); unset = local stand-in router
  FROZEN_AI_KEY?: string; // optional secret for that server
  FROZEN_AI_MODEL?: string; // optional, default frozen-ai
  [k: string]: unknown;
}

export interface Assets { local?: Record<string, string>; html: string; js: string; css: string; sw?: string; manifest?: string; icons?: Record<string, string>; cookie?: { html: string; js: string; css: string } }
export interface Deps { fetchImpl?: typeof fetch; now?: () => number }

const PROVIDERS: ProviderId[] = ["openai", "anthropic", "xai", "gemini", "meta", "groq", "deepseek", "github", "mistral"];
const SESSION_DAYS = 30;
const CHALLENGE_MS = 120_000;
const MAX_PENDING = 200;
const MAX_PROMPT = 20_000;
const RUNNER_ROLES = [
  "Plan. Work out what the question needs and write a short numbered plan for GPT to carry out. Don't do the work yourself.",
  "Run. Carry out Claude's plan in full and hand back the finished work.",
  "Check. Compare GPT's work with your plan and the question, fix anything wrong or missing, then give the complete final answer.",
];
const MAX_INVITE_USES = 100;
const MAX_ROLE = 200; // characters in one pass-off step's job description

const HISTORY_POSTS = 60;
const MODEL_RE = /^[A-Za-z0-9._:\/-]{1,100}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILES = 6;
const MAX_IMAGES = 4;
const MAX_TEXT_FILE = 200_000; // characters
const MAX_TEXT_TOTAL = 400_000;
const MAX_IMAGE_B64 = 1_400_000; // about 1 MB of image
const MAX_ASK_BODY = 8_000_000;
const IMAGE_MIME = ["image/png", "image/jpeg", "image/webp"] as const;
const LABEL_PREFIX = /^\s*\[(?:GPT|Claude|Grok|Gemini|Muse|Groq|DeepSeek|Copilot|Mistral)[^\]\n]{0,40}\]\s*/;
/** Build mode (the composer's Build tab): the person wants something made, not discussed. */
const BUILD_PROMPT =
  "Build mode: the person wants this built. Give a two or three line plan, then every file needed, complete and runnable, " +
  "each in its own fenced code block with the file path on the line before it. No placeholders or TODOs. End with the exact commands to run it.";
const SYSTEM_PROMPT =
  "You are one of several AI engineers working together in Finux, a shared engineering workspace. " +
  "Answer the latest question directly and concretely. Earlier answers from other models may appear in the conversation, labelled with their names in brackets; " +
  "don't start your own reply with your name or a bracketed label. Only speak for yourself: never guess whether another model is connected, active or about to reply. " +
  "Files the user attached appear inside the question as [Attached file: name] blocks, and images are attached directly. " +
  "Never claim to have run code, commands or deployments yourself.";

// ---------- helpers ----------
const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(self), geolocation=()",
  "strict-transport-security": "max-age=31536000",
};
function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, (_k, v) => (v === Infinity ? null : v)), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...SECURITY_HEADERS, ...headers },
  });
}
const err = (status: number, error: string, extra: Record<string, unknown> = {}) => json(status, { error, ...extra });
const randHex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
async function body<T>(req: Request, max = 200_000): Promise<Partial<T>> {
  try {
    const t = await req.text();
    if (t.length > max) return {};
    const v = JSON.parse(t);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
const APP_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-src https://wav.finux.tech/; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}
function auditStatement(db: D1Like, actor: string, action: string, target: string | null, detail: unknown, now: number) {
  return db.prepare(`INSERT INTO audit_events (actor, action, target, detail, created) VALUES (?, ?, ?, ?, ?)`)
    .bind(actor, action, target, detail == null ? null : JSON.stringify(detail), now);
}

async function audit(db: D1Like, actor: string, action: string, target: string | null, detail: unknown, now: number) {
  await auditStatement(db, actor, action, target, detail, now).run();
}

const vaultError = () => err(503, "Key storage is unavailable. The server administrator needs to check the vault.", { code: "vault_error" });
const storageError = (kind: "key" | "connector") => err(500, `Couldn't save the ${kind}. Try again in a moment.`, { code: "db_error" });

async function saveCredential(db: D1Like, owner: string, service: string, sealed: string, now: number, kind: "key" | "connector") {
  // Never replace a working credential without its audit entry.
  try {
    await db.batch([
      db.prepare(`INSERT INTO provider_keys (owner, service, sealed) VALUES (?, ?, ?) ON CONFLICT(owner, service) DO UPDATE SET sealed=excluded.sealed`)
        .bind(owner, service, sealed),
      auditStatement(db, owner, kind + ".replace", service, null, now),
    ]);
    return null;
  } catch {
    return storageError(kind);
  }
}

interface User { id: string; name: string; status: "pending" | "active" }

async function currentUser(req: Request, db: D1Like, now: number): Promise<User | null> {
  const tok = cookie(req, "fz_session");
  if (!tok || !/^[0-9a-f]{64}$/.test(tok)) return null;
  return db.prepare(
    `SELECT u.id, u.name, u.status FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash=? AND s.expires>?`,
  ).bind(await sha256Hex(tok), now).first<User>();
}

async function startSession(db: D1Like, userId: string, now: number, secure: boolean): Promise<string> {
  const tok = randHex(32);
  await db.prepare(`INSERT INTO sessions (token_hash, user_id, created, expires) VALUES (?, ?, ?, ?)`)
    .bind(await sha256Hex(tok), userId, now, now + SESSION_DAYS * 86_400_000).run();
  return `fz_session=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;
}

async function loadPlan(db: D1Like, env: Env, userId: string, now: number): Promise<Plan> {
  const row = await db.prepare(`SELECT plan, status, current_period_end FROM subscriptions WHERE user_id=?`).bind(userId)
    .first<{ plan: Subscription["plan"]; status: Subscription["status"]; current_period_end: number }>();
  return resolvePlan(userId, env, row ? { plan: row.plan, status: row.status, currentPeriodEnd: row.current_period_end } : null, now);
}

async function asksLastHour(db: D1Like, userId: string, now: number): Promise<number> {
  const r = await db.prepare(
    `SELECT COUNT(DISTINCT substr(request_id, 1, 36)) AS n FROM usage_ledger WHERE user_id=? AND created>=?`,
  ).bind(userId, now - 3_600_000).first<{ n: number }>();
  return r?.n ?? 0;
}

async function sponsoredSpent(db: D1Like, userId: string, now: number): Promise<number> {
  const r = await db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN status='reserved' THEN reserved_cents ELSE cost_cents END),0) AS c
     FROM usage_ledger WHERE user_id=? AND sponsored=1 AND created>=?`,
  ).bind(userId, monthStart(now)).first<{ c: number }>();
  return r?.c ?? 0;
}

/** The person's connectors, unsealed. Bad rows are skipped, never shown. */
async function userConnectors(db: D1Like, env: Env, userId: string): Promise<Connector[]> {
  if (!env.FINUX_VAULT) return [];
  const rows = await db.prepare(`SELECT service, sealed FROM provider_keys WHERE owner=? AND service LIKE 'mcp:%' ORDER BY service`)
    .bind(userId).all<{ service: string; sealed: string }>();
  const out: Connector[] = [];
  for (const r of rows.results.slice(0, MAX_CONNECTORS)) {
    try {
      const c = JSON.parse(await open(env.FINUX_VAULT, userId, r.service, r.sealed));
      const url = connectorUrl(c.url);
      if (url) out.push({ name: r.service.slice(CONNECTOR_PREFIX.length), url, ...(c.token ? { token: String(c.token) } : {}) });
    } catch { /* unreadable row: skip */ }
  }
  return out;
}


async function userKey(db: D1Like, env: Env, userId: string, provider: ProviderId): Promise<string | null> {
  const row = await db.prepare(`SELECT sealed FROM provider_keys WHERE owner=? AND service=?`).bind(userId, provider).first<{ sealed: string }>();
  if (!row || !env.FINUX_VAULT) return null;
  try {
    return await open(env.FINUX_VAULT, userId, provider, row.sealed);
  } catch {
    return null;
  }
}

/**
 * Private conversations are "private" (the original one) or "chat:<id>", always
 * scoped by owner. Team rooms are "team:<id>" and shared by their members.
 */
function normRoom(v: unknown): string | null {
  const r = typeof v === "string" ? v : "private";
  if (r === "private" || r === "cookie") return r;
  return /^(team|chat):[0-9a-f]{16}$/.test(r) ? r : null;
}
const isTeam = (room: string) => room.startsWith("team:");

async function roomPosts(db: D1Like, userId: string, room: string, plan: Plan, now: number, limit: number) {
  const since = plan.historyDays == null ? 0 : now - plan.historyDays * 86_400_000;
  const q = !isTeam(room)
    ? db.prepare(`SELECT id, owner, room, author, body, sent, request_id, kind, provider, model FROM posts
                  WHERE owner=? AND room=? AND sent>=? ORDER BY id DESC LIMIT ?`).bind(userId, room, since, limit)
    : db.prepare(`SELECT id, owner, room, author, body, sent, request_id, kind, provider, model FROM posts
                  WHERE room=? AND sent>=? ORDER BY id DESC LIMIT ?`).bind(room, since, limit);
  const r = await q.all<{ id: number; owner: string; room: string; author: string; body: string; sent: number; request_id: string | null; kind: string | null; provider: string | null; model: string | null }>();
  return r.results.reverse();
}

// ---------- the ask pipeline ----------
const MAX_MODELS_PER_AI = 3;
/** When an AI answers with more than one of its models, each answer is named by its model and
 * the second and third get their own ledger rows (the first keeps the plain request ID). */
function modelSlot(picks: ProviderPick[], i: number, requestId: string): { label?: string; ledgerId?: string } {
  const p = picks[i];
  const same = picks.filter((x) => x.id === p.id);
  if (same.length < 2) return {};
  const n = picks.slice(0, i).filter((x) => x.id === p.id).length;
  return { label: `${ADAPTERS[p.id].label} · ${p.model}`.slice(0, 80), ...(n ? { ledgerId: `${requestId}:m${n + 1}` } : {}) };
}
interface ProviderPick { id: ProviderId; model: string }
/** FrostWAIV is Jacob's own model: it answers from the owner's lesson pack, free and keyless. */
const WAIV = { id: "frostwaiv", label: "FrostWAIV" } as const;
const WAIV_MAX_TEXT = 900_000;
let waivCache: { hash: string; count: number; model: ReturnType<typeof waivFit> } | null = null;
async function waivModel(db: D1Like) {
  // Check the small hash first. The lesson pack can be close to 1 MB, and DINO, FI and
  // FrostWAIV look it up on every question, so read it again only when it changed.
  const head = await db.prepare(`SELECT hash FROM waiv_pack WHERE id=1`).bind().first<{ hash: string }>();
  if (!head) return null;
  if (waivCache?.hash === head.hash) return waivCache;
  const row = await db.prepare(`SELECT lessons, count, hash FROM waiv_pack WHERE id=1`).bind().first<{ lessons: string; count: number; hash: string }>();
  if (!row) return null;
  waivCache = { hash: row.hash, count: row.count, model: waivFit(JSON.parse(row.lessons)) };
  return waivCache;
}
// Keep DINO prompts out of the chat log. Starter answers work before the first upload.
const dinoStarter = waivFit([
  { q: "Who are you?", a: "I’m DINO, the Frozen Intelligence assistant in Virgo. I answer from FrostWAIV lessons." },
  { q: "What is Virgo?", a: "Virgo is your AI workspace. Tap the model picker to choose DINO or one of your connected chat models." },
  { q: "What is Frozen Intelligence?", a: "Frozen Intelligence is Virgo’s native API. DINO matches your question to FrostWAIV lessons without calling an outside provider." },
  { q: "How do I leave a message?", a: "On a DINO call, say leave a message, wait for the prompt, then speak your note." },
  { q: "How do I make a study plan?", a: "Choose one goal for this week. Set aside a short session each day and end by recalling what you learned without looking at your notes." },
]);
async function dinoLesson(db: D1Like, prompt: string, useSitePack: boolean) {
  const starter = dinoStarter.predict(prompt);
  if (starter?.exact) return starter.row.a;
  // The owner's own lessons come first. Small talk fills in what they don't cover.
  const taught = useSitePack ? (await waivModel(db))?.model.predict(prompt)?.row.a : null;
  return taught ?? dinoChat(prompt);
}
/** FrostWAIV's answer, saved like any other. No lesson means no answer, unless the team asked to see it. */
async function runWaiv(db: D1Like, user: User, room: string, requestId: string, prompt: string, showMiss: boolean, now: number) {
  const m = await waivModel(db);
  if (!m) return showMiss ? { provider: WAIV.id, model: "no-lessons", ok: false as const, code: "no_lessons", message: "FrostWAIV has no lessons yet. The site owner can add a lesson pack in Admin." } : null;
  const hit = m.model.predict(prompt);
  if (!hit && !showMiss) return null;
  const text = hit ? hit.row.a : "I don't have a lesson for that yet.";
  const model = `lessons-${m.count}`;
  await db.prepare(`INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind, provider, model) VALUES (?, NULL, ?, ?, ?, ?, ?, 'answer', ?, ?)`)
    .bind(user.id, room, WAIV.label, text, now, requestId, WAIV.id, model).run();
  const saved = await db.prepare(`SELECT id, body FROM posts WHERE owner=? AND room=? AND request_id=? AND kind='answer' AND author=?`)
    .bind(user.id, room, requestId, WAIV.label).first<{ id: number; body: string }>();
  return { provider: WAIV.id, model, ok: true as const, postId: saved?.id ?? 0, text: saved?.body ?? text, sponsored: false, costCents: 0 };
}

type ProviderOutcome =
  | { provider: ProviderId; model: string; label?: string; ok: true; postId: number; text: string; sponsored: boolean; costCents: number; repeated?: boolean }
  | { provider: ProviderId; model: string; label?: string; ok: false; code: string; message: string };

async function runProvider(args: {
  db: D1Like; env: Env; plan: Plan; user: User; room: string; requestId: string; kind: "answer" | "review" | "pass";
  pick: ProviderPick; output: number; history: Turn[]; promptChars: number; deps: Deps; now: number; retryFailed?: boolean; system?: string;
  /** When one AI answers with two or more of its models: the post's name, and its own ledger row. */
  label?: string; ledgerId?: string;
}): Promise<ProviderOutcome> {
  const { db, env, plan, user, room, kind, pick, deps, now } = args;
  const requestId = args.ledgerId ?? args.requestId;
  const postRequestId = args.requestId;
  const label = args.label ?? ADAPTERS[pick.id].label;
  const base = { provider: pick.id, model: pick.model, ...(args.label ? { label } : {}) };
  // open → chooseKey
  const own = await userKey(db, env, user.id, pick.id);
  const choice = await chooseKey({
    db, env: env as Record<string, string | undefined>, plan, userId: user.id, provider: pick.id, model: pick.model,
    userKey: own, promptChars: args.promptChars, maxOutputTokens: args.output, now,
  });
  if (!choice.ok) return { ...base, ok: false, code: choice.code, message: choice.message };
  // claim (idempotent per user+request+provider; budget re-checked atomically)
  const claimArgs = {
    userId: user.id, requestId, provider: pick.id, model: pick.model, sponsored: choice.sponsored,
    reserveCents: choice.reserveCents, budgetCents: pacedBudgetCents(plan.sponsoredCentsPerMonth, now), now,
  };
  let c = await claim(db, claimArgs);
  if (!c.claimed && c.existing?.status === "failed" && args.retryFailed) {
    // A failed call cost nothing and released its reservation. An explicit Retry clears
    // that row and claims again; concurrent retries still only get one claim.
    await db.prepare(`DELETE FROM usage_ledger WHERE user_id=? AND request_id=? AND provider=? AND status='failed'`)
      .bind(user.id, requestId, pick.id).run();
    c = await claim(db, claimArgs);
  }
  if (!c.claimed) {
    if (c.existing?.status === "done" && c.existing.post_id) {
      const p = await db.prepare(`SELECT body FROM posts WHERE id=?`).bind(c.existing.post_id).first<{ body: string }>();
      return { ...base, ok: true, postId: c.existing.post_id, text: p?.body ?? "", sponsored: choice.sponsored, costCents: 0, repeated: true };
    }
    if (c.existing?.status === "reserved") return { ...base, ok: false, code: "in_progress", message: "This answer is still being written. Refresh in a moment." };
    if (c.existing?.status === "failed") return { ...base, ok: false, code: "failed_before", message: `${label} failed on this question. Press Retry to try again.` };
    return { ...base, ok: false, code: "budget_exhausted", message: "Included usage for this month is used up. Add your own key to keep going." };
  }
  // ask → save → settle
  try {
    const connectors = MCP_PROVIDERS.includes(pick.id) ? await userConnectors(db, env, user.id) : [];
    const input = { model: pick.model, system: args.system ?? SYSTEM_PROMPT, history: args.history, maxOutputTokens: args.output };
    let r;
    try {
      r = await ask(pick.id, choice.key, { ...input, connectors }, { fetchImpl: deps.fetchImpl, timeoutMs: connectors.length ? 150_000 : 90_000 });
    } catch (e: any) {
      // A broken connector (bad token, server down, unsupported option) shouldn't take the AI down
      // with it. Unless the key itself was refused or is out of credit, ask once more without them.
      console.warn(JSON.stringify({ event: "provider_failed", provider: pick.id, status: e?.status ?? null, connectors: connectors.length }));
      // Only an HTTP error from the AI counts; a refused key, no credit, or a reply that
      // leaked a secret (status null) fails as before.
      if (!connectors.length || !Number.isInteger(e?.status) || [401, 403, 429].includes(e.status)) throw e;
      r = await ask(pick.id, choice.key, { ...input, connectors: [] }, { fetchImpl: deps.fetchImpl, timeoutMs: 90_000 });
      const tokens = connectors.map((c) => c.token ?? "").filter((t) => t.length >= 8);
      if (tokens.some((t) => r!.text.includes(t) || r!.model.includes(t))) throw e;
      console.warn(JSON.stringify({ event: "provider_ok_without_connectors", provider: pick.id }));
    }
    const text = r.text.replace(LABEL_PREFIX, "").trim() || "(empty answer)";
    await db.prepare(
      `INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind, provider, model) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(user.id, room, label, text, now, postRequestId, kind, pick.id, r.model).run();
    const saved = await db.prepare(`SELECT id FROM posts WHERE owner=? AND room=? AND request_id=? AND kind=? AND author=?`)
      .bind(user.id, room, postRequestId, kind, label).first<{ id: number }>();
    const price = priceOf(env as Record<string, string | undefined>, pick.id, pick.model);
    const cost = choice.sponsored && price
      ? costCents(price, r.inputTokens ?? Math.ceil(args.promptChars / 3), r.outputTokens ?? args.output)
      : 0;
    await settle(db, { userId: user.id, requestId, provider: pick.id }, { ok: true, costCents: cost, postId: saved!.id, inputTokens: r.inputTokens, outputTokens: r.outputTokens });
    return { ...base, ok: true, postId: saved!.id, text, sponsored: choice.sponsored, costCents: cost };
  } catch (e: any) {
    await settle(db, { userId: user.id, requestId, provider: pick.id }, { ok: false });
    return { ...base, ok: false, code: "provider_error", message: explainFailure(pick.id, { status: e?.status, message: e?.message }) };
  }
}

interface AttRow { id: number; owner: string; request_id: string; name: string; mime: string; kind: "text" | "image"; size: number; data?: string }

/** Attachments for the given questions, scoped the same way as the posts they belong to. */
async function attachmentsFor(db: D1Like, userId: string, room: string, requestIds: string[], withData: boolean): Promise<AttRow[]> {
  const ids = [...new Set(requestIds.filter(Boolean))].slice(-90); // D1 allows 100 bound parameters
  if (!ids.length) return [];
  const cols = `id, owner, request_id, name, mime, kind, size${withData ? ", data" : ""}`;
  const marks = ids.map(() => "?").join(",");
  const r = !isTeam(room)
    ? await db.prepare(`SELECT ${cols} FROM attachments WHERE owner=? AND room=? AND request_id IN (${marks}) ORDER BY id`).bind(userId, room, ...ids).all<AttRow>()
    : await db.prepare(`SELECT ${cols} FROM attachments WHERE room=? AND request_id IN (${marks}) ORDER BY id`).bind(room, ...ids).all<AttRow>();
  return r.results;
}

function toTurns(posts: Awaited<ReturnType<typeof roomPosts>>, names: Map<string, string>, atts: AttRow[] = [], currentRequest = ""): Turn[] {
  return posts.map((p) => {
    if (p.kind !== "question") return { role: "assistant" as const, text: p.body, author: p.kind === "review" ? `${p.author} review` : p.author };
    const mine = atts.filter((a) => a.request_id === p.request_id && a.owner === p.owner);
    let text = p.body;
    const images: Img[] = [];
    for (const a of mine) {
      if (a.kind === "text") text += `\n\n[Attached file: ${a.name}]\n\`\`\`\n${a.data ?? ""}\n\`\`\``;
      else if (p.request_id === currentRequest && a.data) images.push({ mime: a.mime as Img["mime"], data: a.data });
      else text += `\n\n[Image attached earlier: ${a.name}]`;
    }
    return { role: "user" as const, text, author: names.get(p.owner) ?? "user", ...(images.length ? { images } : {}) };
  });
}

interface InAtt { name: string; mime: string; data: string }
function cleanName(v: unknown): string {
  return (typeof v === "string" ? v : "").replace(/[\u0000-\u001f<>"\\/]/g, "").trim().slice(0, 120) || "file";
}
/** Validate uploaded files. Text arrives as UTF-8 text, images as base64. */
function parseAttachments(v: unknown): { ok: true; files: { name: string; mime: string; kind: "text" | "image"; data: string; size: number }[] } | { ok: false; error: string } {
  if (v == null) return { ok: true, files: [] };
  if (!Array.isArray(v)) return { ok: false, error: "Bad attachments." };
  if (v.length > MAX_FILES) return { ok: false, error: `Attach up to ${MAX_FILES} files per question.` };
  const files: { name: string; mime: string; kind: "text" | "image"; data: string; size: number }[] = [];
  let textTotal = 0;
  const seen = new Set<string>();
  for (const raw of v as Partial<InAtt>[]) {
    let name = cleanName(raw?.name);
    for (let n = 2; seen.has(name); n++) name = `${cleanName(raw?.name)} (${n})`;
    seen.add(name);
    const mime = typeof raw?.mime === "string" ? raw.mime.toLowerCase() : "";
    const data = typeof raw?.data === "string" ? raw.data : "";
    if ((IMAGE_MIME as readonly string[]).includes(mime)) {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length > MAX_IMAGE_B64) return { ok: false, error: `${name} is too big. Images can be up to about 1 MB.` };
      files.push({ name, mime, kind: "image", data, size: Math.floor((data.length * 3) / 4) });
    } else {
      if (data.includes("\u0000")) return { ok: false, error: `${name} looks like a binary file. Attach text, code or images.` };
      if (data.length > MAX_TEXT_FILE) return { ok: false, error: `${name} is too long. Text files can be up to ${MAX_TEXT_FILE.toLocaleString()} characters.` };
      textTotal += data.length;
      files.push({ name, mime: "text/plain", kind: "text", data, size: new TextEncoder().encode(data).length });
    }
  }
  if (files.filter((f) => f.kind === "image").length > MAX_IMAGES) return { ok: false, error: `Attach up to ${MAX_IMAGES} images per question.` };
  if (textTotal > MAX_TEXT_TOTAL) return { ok: false, error: "Those files are too long together. Attach fewer or shorter files." };
  return { ok: true, files };
}

// Image generation (Pro): one image from a prompt, with the person's own Gemini, GPT or Grok key
// (the owner may also use the server's keys). Gemini goes first. The prompt is saved as a
// question and the image as an attachment on it named generated-1.<ext>.
const MAX_GENERATED_B64 = 1_900_000; // D1 keeps a value up to about 2 MB
async function handleImage(req: Request, env: Env, db: D1Like, user: User, deps: Deps, now: number): Promise<Response> {
  const b = await body<{ room: string; prompt: string; requestId: string; provider?: string }>(req);
  const room = normRoom(b.room);
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  const requestId = str(b.requestId, 40);
  if (!room) return err(400, "Unknown room.");
  if (!prompt || prompt.length > 4000) return err(400, "Describe the image in up to 4,000 characters.");
  if (!UUID_RE.test(requestId)) return err(400, "Missing request ID. Refresh the page.");
  const access = await roomAccess(db, user.id, room);
  if (access !== "write" && access !== "admin") return err(403, "You can't post in this room.");
  const plan = await loadPlan(db, env, user.id, now);
  if (!plan.images) return err(402, "Making images is a Pro feature.", { code: "upgrade_required" });
  if ((await asksLastHour(db, user.id, now)) >= plan.asksPerHour) return err(429, "Hourly limit reached. Try again later.", { code: "limit_reached" });
  const wanted = IMAGE_PROVIDERS.filter((p) => !b.provider || p === b.provider);
  let last = "Add a Gemini, GPT or Grok key under Keys to make images.";
  for (const provider of wanted) {
    const key = (await userKey(db, env, user.id, provider)) ?? (plan.id === "owner" ? (env as any)[ENV_KEY[provider]] ?? null : null);
    if (!key) continue;
    let model: string | undefined;
    try { model = imageModels(provider, await listModels(provider, key, { fetchImpl: deps.fetchImpl }))[0]; } catch { /* try the next AI */ }
    if (!model) { last = `${ADAPTERS[provider].label} has no image model on your key.`; continue; }
    const c = await claim(db, { userId: user.id, requestId, provider, model, sponsored: false, reserveCents: 0, budgetCents: 0, now });
    if (!c.claimed) return err(409, "This image is already being made. Start a new one.");
    try {
      const img = await generateImage(provider, key, model, prompt, { fetchImpl: deps.fetchImpl });
      if (img.data.length > MAX_GENERATED_B64) throw new Error("too big");
      const ext = img.mime === "image/jpeg" ? "jpg" : img.mime.split("/")[1];
      await db.prepare(`INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind) VALUES (?, NULL, ?, ?, ?, ?, ?, 'question')`)
        .bind(user.id, room, user.name, prompt, now, requestId).run();
      await db.prepare(`INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind, provider, model) VALUES (?, NULL, ?, ?, ?, ?, ?, 'answer', ?, ?)`)
        .bind(user.id, room, ADAPTERS[provider].label, `Here's your image, made by ${ADAPTERS[provider].label}.`, now, requestId, provider, model).run();
      await db.prepare(`INSERT OR IGNORE INTO attachments (owner, room, request_id, name, mime, kind, size, data, created) VALUES (?, ?, ?, ?, ?, 'image', ?, ?, ?)`)
        .bind(user.id, room, requestId, `generated-1.${ext}`, img.mime, Math.floor((img.data.length * 3) / 4), img.data, now).run();
      const saved = await db.prepare(`SELECT id FROM posts WHERE owner=? AND room=? AND request_id=? AND kind='answer'`).bind(user.id, room, requestId).first<{ id: number }>();
      await settle(db, { userId: user.id, requestId, provider }, { ok: true, costCents: 0, postId: saved?.id ?? 0 });
      const att = await db.prepare(`SELECT id FROM attachments WHERE owner=? AND request_id=? AND name=?`).bind(user.id, requestId, `generated-1.${ext}`).first<{ id: number }>();
      return json(200, { requestId, provider, model, label: ADAPTERS[provider].label, fileId: att?.id ?? null });
    } catch (e: any) {
      await settle(db, { userId: user.id, requestId, provider }, { ok: false });
      console.warn(JSON.stringify({ event: "image_failed", provider, status: e?.status ?? null }));
      last = e?.message === "too big" ? `${ADAPTERS[provider].label}'s image was too big to save. Try a simpler picture.` : explainFailure(provider, { status: e?.status, message: e?.message });
      return err(502, last);
    }
  }
  return err(400, last);
}

/** opts.system and opts.internal are for the server's own callers (Cookie, the MCP tool); the browser can never set them. */
async function handleAsk(req: Request, env: Env, db: D1Like, user: User, deps: Deps, now: number, opts: { system?: string; internal?: boolean } = {}): Promise<Response> {
  const b = await body<{ room: string; prompt: string; requestId: string; providers: (ProviderPick & { role?: string })[]; crossReview: boolean; retry: boolean; attachments: InAtt[]; mode?: string; waiv?: boolean; admins?: unknown; governor?: unknown; intent?: string }>(req, MAX_ASK_BODY);
  // Runner: Claude plans, ChatGPT does the work, Claude checks it and gives the final answer.
  const runner = b.mode === "runner";
  const chain = b.mode === "chain" || runner;
  const room = normRoom(b.room);
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  const requestId = str(b.requestId, 40);
  if (!room) return err(400, "Unknown room.");
  if (!prompt || prompt.length > MAX_PROMPT) return err(400, `Write a question up to ${MAX_PROMPT.toLocaleString()} characters.`);
  if (!UUID_RE.test(requestId)) return err(400, "Missing request ID. Refresh the page.");
  const parsed = parseAttachments(b.attachments);
  if (!parsed.ok) return err(400, parsed.error);
  const picks: ProviderPick[] = [];
  const roles: string[] = [];
  for (const p of Array.isArray(b.providers) ? b.providers : []) {
    if (!p || !PROVIDERS.includes(p.id as ProviderId) || typeof p.model !== "string" || !MODEL_RE.test(p.model)) return err(400, "Unknown model.");
    // Side by side can use up to three models from one AI; a chain takes each AI once.
    const same = picks.filter((x) => x.id === p.id);
    if (same.length && (chain || same.length >= MAX_MODELS_PER_AI || same.some((x) => x.model === p.model))) {
      return err(400, chain ? "Pick each provider once." : `Pick up to ${MAX_MODELS_PER_AI} different models from each AI.`);
    }
    picks.push({ id: p.id as ProviderId, model: p.model });
    roles.push(typeof p.role === "string" ? p.role.replace(/\s+/g, " ").trim().slice(0, MAX_ROLE) : "");
  }
  if (runner && !(picks.length === 2 && picks.some((p) => p.id === "anthropic") && picks.some((p) => p.id === "openai"))) {
    return err(400, "Runner mode needs Claude and ChatGPT, each with a model picked.");
  }

  // roomAccess
  const access = await roomAccess(db, user.id, room);
  if (access !== "write" && access !== "admin") return err(403, "You can't post in this room.");
  // A dedicated branch makes a local miss incapable of invoking the paid router.
  if (b.mode === "fi") {
    if (parsed.files.length || picks.length || b.crossReview) return err(400, "DINO takes text alone. Select a different model for files or team review.");
    let answer;
    try { answer = await fiAnswer(q => dinoLesson(db, q, true), prompt); }
    catch { return err(503, "FrostWAIV lessons are unavailable. No external model was called."); }
    const matches = await db.prepare("SELECT room, body FROM posts WHERE owner=? AND request_id=? AND kind='question'").bind(user.id, requestId).first<{room:string;body:string}>();
    if (matches && (matches.room !== room || matches.body !== prompt)) return err(409, "Start a new question to continue.");
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO posts (owner,room,author,body,sent,request_id,kind) VALUES (?,?,?,?,?,?,'question')")
        .bind(user.id,room,user.name,prompt,now,requestId),
      db.prepare("INSERT OR IGNORE INTO posts (owner,room,author,body,sent,request_id,kind,provider,model) VALUES (?,?,?,?,?,?,'answer','fi',?)")
        .bind(user.id,room,FI_LABEL,answer.text,now,requestId,FI_MODEL),
    ]);
    const saved = await db.prepare("SELECT id,body FROM posts WHERE owner=? AND room=? AND request_id=? AND kind='answer' AND provider='fi'")
      .bind(user.id,room,requestId).first<{id:number;body:string}>();
    if (!saved) return err(409, "Start a new question to continue.");
    return json(200, { requestId, results: [{ ok: true, provider: "fi", model: FI_MODEL, label: FI_LABEL, postId: saved.id, text: saved.body, sponsored: false, costCents: 0 }], reviews: [] });
  }
  // resolvePlan → checkAsk
  const plan = await loadPlan(db, env, user.id, now);
  const already = await db.prepare(`SELECT 1 AS x FROM usage_ledger WHERE user_id=? AND request_id=? LIMIT 1`).bind(user.id, requestId).first();
  const recent = await asksLastHour(db, user.id, now);
  // Frozen AI (the first model): it decides which of the connected AIs answer, then merges
  // their answers. The browser sends every AI it may use; only the ones Frozen AI picks run.
  const frozen = b.mode === "frozen" && !chain && !opts.system;
  // On Free, Frozen AI picks; choosing the AIs yourself is part of Light and Pro (Jacob, Dec 25).
  if (!plan.pickModels && !frozen && !opts.system && !opts.internal && (picks.length || b.waiv !== true)) {
    return err(402, "On Free, Frozen AI picks the AIs for each question. Choosing them yourself, side by side, chains and Runner are part of Light and Pro.", { code: "upgrade_required" });
  }
  let routed: FrozenRoute | null = null;
  let geminiPlan: GeminiPlan | null = null;
  if (frozen) {
    if (!picks.length) return err(400, "Connect an AI first, then Frozen AI can pick one for each question.", { code: "no_key" });
    if (!already && recent >= plan.asksPerHour) return err(429, "Hourly question limit reached. Try again later.", { code: "limit_reached" });
    const unique = picks.filter((p, i) => picks.findIndex((x) => x.id === p.id) === i);
    // Only AIs that can answer on this account: its own key, or the owner's server keys for the owner.
    const usable: ProviderPick[] = [];
    for (const p of unique) if ((await userKey(db, env, user.id, p.id)) || (plan.id === "owner" && env[ENV_KEY[p.id]])) usable.push(p);
    // Skip an AI whose last two calls here failed (bad key, out of credits), unless it's the only one.
    const candidates = healthy(usable.length ? usable : unique, already ? new Set() : await failingAIs(db, user.id, now));
    // The same question asked again (a double tap, a dropped connection) goes to the same AIs.
    const before = already ? (await db.prepare(`SELECT provider FROM usage_ledger WHERE user_id=? AND request_id=?`).bind(user.id, requestId).all<{ provider: string }>()).results.map((r) => r.provider) : [];
    const learned = await loadLearned(db, env.FINUX_VAULT, user.id);
    const picture = parsed.files.some((f) => f.kind === "image"), build = b.intent === "build";
    const intent = intentOf(prompt, picture, build);
    if (before.length && candidates.some((c) => before.includes(c.id))) {
      routed = { picks: candidates.filter((c) => before.includes(c.id)), intent, by: "stand-in", reason: "same question" };
    } else {
      // Gemini is the planner (Jacob, Dec 29): it picks the AIs and sets the token budget.
      // Its key: the person's own, the owner's server key on the owner plan, or GEMINI_PLANNER_KEY if set.
      const gkey = (await userKey(db, env, user.id, "gemini")) ?? (plan.id === "owner" ? (env.GEMINI_API_KEY ?? null) : null) ?? (env.GEMINI_PLANNER_KEY || null);
      if (gkey) {
        const turns = (await db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE owner=? AND room=?`).bind(user.id, room).first<{ n: number }>().catch(() => null))?.n ?? 0;
        geminiPlan = await planWithGemini({ key: gkey, model: plannerModel(env, candidates), prompt, intent, candidates, cap: plan.maxProvidersPerAsk, learned, build, picture, turns, fetchImpl: deps.fetchImpl });
      }
      routed = geminiPlan
        ? { picks: geminiPlan.use.map((id) => candidates.find((c) => c.id === id)!), intent, by: "gemini", reason: geminiPlan.reason || intent }
        : await frozenRoute({ env, owner: user.id, prompt, candidates, maxProviders: plan.maxProvidersPerAsk, picture, build, learned, fetchImpl: deps.fetchImpl });
    }
    picks.splice(0, picks.length, ...routed.picks);
    roles.splice(0, roles.length, ...routed.picks.map(() => ""));
  }
  // FrostWAIV joins any mode but the chains, free, and doesn't count toward the model limit.
  const waiv = b.waiv === true && !chain;
  const gate = waiv && !picks.length
    ? (already || recent < plan.asksPerHour ? { ok: true as const } : { ok: false as const, code: "limit_reached", message: "Hourly question limit reached. Try again later." })
    : checkAsk(plan, picks.map((p) => p.id), {
    crossReview: !!b.crossReview && !chain && !frozen,
    asksInLastHour: already ? 0 : recent, // a retry of the same question isn't a new ask
  });
  if (!gate.ok) return err(gate.code === "upgrade_required" ? 402 : 429, gate.message, { code: gate.code });

  // Save the files and the question once per request ID.
  for (const f of parsed.files) {
    await db.prepare(`INSERT OR IGNORE INTO attachments (owner, room, request_id, name, mime, kind, size, data, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(user.id, room, requestId, f.name, f.mime, f.kind, f.size, f.data, now).run();
  }
  await db.prepare(
    `INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind) VALUES (?, NULL, ?, ?, ?, ?, ?, 'question')`,
  ).bind(user.id, room, user.name, prompt, now, requestId).run();

  const posts = await roomPosts(db, user.id, room, plan, now, HISTORY_POSTS);
  const names = await nameMap(db, posts.map((p) => p.owner));
  // On retry, anchor the context at this question, even if newer messages arrived.
  const index = posts.findIndex(p => p.owner === user.id && p.request_id === requestId && p.kind === "question");
  if (index < 0 || posts[index].body !== prompt) return err(409, "Start a new question to continue.");
  const kept = posts.slice(0, index + 1);
  const atts = await attachmentsFor(db, user.id, room, kept.filter((p) => p.kind === "question").map((p) => p.request_id ?? ""), true);
  const { history, stats } = govern(toTurns(kept, names, atts, requestId), {
    mode: b.governor, build: b.intent === "build", providers: picks.length,
    files: atts.some(a => a.request_id === requestId), pressure: recent / plan.asksPerHour,
    ...(geminiPlan ? { plan: { output: geminiPlan.output, allowance: CONTEXT_CHARS[geminiPlan.context] } } : {}),
  });
  const output = stats.output;
  const askedNames = runner ? "Claude → GPT → Claude" : picks.map((p) => ADAPTERS[p.id].label).join(chain ? " → " : ", ");
  const system = opts.system ? opts.system : runner
    ? `${SYSTEM_PROMPT} This is a FrostAIGPT runner: Claude plans, GPT carries out the plan, then Claude checks the work and gives the final answer.`
    : chain
    ? `${SYSTEM_PROMPT} This is a FrostAIGPT pass-off chain: ${askedNames}. Each model builds on the work before it and hands a better version to the next.`
    : `${SYSTEM_PROMPT} This question was sent to: ${askedNames}.${geminiPlan ? briefLine(geminiPlan) : ""}`;
  const promptChars = history.reduce((n, t) => n + t.text.length + (t.images?.length ?? 0) * 1500 * 3, system.length);

  const sys = b.intent === "build" ? `${system} ${BUILD_PROMPT}` : system;
  if (runner) {
    const claude = picks.find((p) => p.id === "anthropic")!, gpt = picks.find((p) => p.id === "openai")!;
    const out = await runChain({ db, env, plan, user, room, requestId, picks: [claude, gpt, claude], roles: RUNNER_ROLES, output, history, system: sys, deps, now, retry: !!b.retry,
      steps: [{ requestId, kind: "pass" }, { requestId, kind: "pass" }, { requestId: `${requestId}:review`, kind: "review" }] });
    // Claude's check is the final word, shown and read out like an admin review.
    return json(200, { requestId, governor: stats, results: out.slice(0, 2), reviews: out.slice(2) });
  }
  if (chain) return json(200, { requestId, governor: stats, results: await runChain({ db, env, plan, user, room, requestId, picks, roles, output, history, system: sys, deps, now, retry: !!b.retry }), reviews: [] });

  const waivP = waiv ? runWaiv(db, user, room, requestId, prompt, b.mode === "team" || !picks.length, now).catch(() => null) : Promise.resolve(null);
  const settled = await Promise.allSettled(picks.map((pick, i) =>
    runProvider({ db, env, plan, user, room, requestId, kind: "answer", pick, output, history, promptChars, deps, now, retryFailed: !!b.retry, system: sys, ...modelSlot(picks, i, requestId) })));
  const results: ProviderOutcome[] = settled.map((s, i) =>
    s.status === "fulfilled" ? s.value : { provider: picks[i].id, model: picks[i].model, ok: false, code: "internal", message: "Something went wrong with this model." });

  // Only models that answered can review. GPT contributes its answer to the team.
  let reviews: ProviderOutcome[] = [];
  const answered = results.filter((r): r is Extract<ProviderOutcome, { ok: true }> => r.ok);
  // Gemini's plan says whether two answers are worth merging (a merge is one more call).
  if (frozen && answered.length >= 2 && (!geminiPlan || geminiPlan.merge)) {
    const merged = await mergeAnswers({ db, env, plan, user, room, requestId, prompt, answered, history, output, system: sys, deps, now });
    const mine = await waivP;
    return json(200, { requestId, governor: stats, results: mine ? [...results, mine] : results, reviews: merged ? [merged] : [], frozen: routed && frozenInfo(routed, geminiPlan) });
  }
  if (b.crossReview && answered.length >= 2 && !frozen) {
    const { ids, adminReview } = teamReviewers(answered.map(a => a.provider), b.admins);
    const reviewers = ids.map(id => answered.find(a => a.provider === id)!);
    const reviewPrompt = adminReview
      ? "You are an admin of this AI team. Read the team's answers above to the latest question, point out mistakes, risks and anything missing, then give the team's final answer briefly."
      : "Review the other models' answers above to the latest question. Point out mistakes, risks and anything missing, then give your corrected final answer briefly.";
    const reviewHistory: Turn[] = [
      ...history,
      ...answered.map((a) => ({ role: "assistant" as const, text: a.text, author: ADAPTERS[a.provider].label })),
      { role: "user" as const, text: reviewPrompt, author: user.name },
    ];
    const chars = reviewHistory.reduce((n, t) => n + t.text.length, 0);
    const rs = await Promise.allSettled(reviewers.map((a) => {
      const goddess = adminReview && a.provider === "gemini";
      const system = goddess
        ? `${sys} Your team review name is ${GEMINI_REVIEWER}. Use a warm, direct feminine voice. Check the evidence and flag uncertainty.`
        : sys;
      return runProvider({ db, env, plan, user, room, requestId: `${requestId}:review`, kind: "review", output,
        pick: { id: a.provider, model: a.model }, history: reviewHistory, promptChars: chars + system.length,
        deps, now, system, ...(goddess ? { label: GEMINI_REVIEWER } : {}) });
    }));
    reviews = rs.map((s, i) =>
      s.status === "fulfilled" ? s.value : { provider: reviewers[i].provider, model: reviewers[i].model, ok: false, code: "internal", message: "Review failed." });
  }
  const mine = await waivP;
  return json(200, { requestId, governor: stats, results: mine ? [...results, mine] : results, reviews, ...(routed ? { frozen: frozenInfo(routed, geminiPlan) } : {}) });
}

const frozenInfo = (r: FrozenRoute, g?: GeminiPlan | null) => ({ by: r.by, intent: r.intent, reason: r.reason, picked: r.picks.map((p) => p.id),
  ...(g ? { planner: PLANNER_LABEL, tokens: g.output, context: g.context, merge: g.merge } : {}) });

/**
 * Frozen AI's merged answer: one answer built from the best parts of the others, saved as the
 * question's final word. The real Frozen AI server writes it when it's online (no charge to the
 * person); until then the first AI Frozen AI picked writes it on the person's own key.
 */
async function mergeAnswers(a: {
  db: D1Like; env: Env; plan: Plan; user: User; room: string; requestId: string; prompt: string;
  answered: Extract<ProviderOutcome, { ok: true }>[]; history: Turn[]; output: number; system: string; deps: Deps; now: number;
}) {
  const reviewId = `${a.requestId}:review`;
  const answers = a.answered.map((x) => ({ label: x.label ?? ADAPTERS[x.provider].label, text: x.text }));
  const text = await mergeWithFrozen(a.env, a.user.id, a.prompt, answers, a.output, a.deps.fetchImpl);
  if (text) {
    const model = typeof a.env.FROZEN_AI_MODEL === "string" && MODEL_RE.test(a.env.FROZEN_AI_MODEL) ? a.env.FROZEN_AI_MODEL : "frozen-ai";
    await a.db.prepare(`INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind, provider, model) VALUES (?, NULL, ?, ?, ?, ?, ?, 'review', ?, ?)`)
      .bind(a.user.id, a.room, FROZEN_LABEL, text.slice(0, 200_000), a.now, reviewId, FROZEN_ID, model).run();
    const saved = await a.db.prepare(`SELECT id, body FROM posts WHERE owner=? AND room=? AND request_id=? AND kind='review' AND author=?`)
      .bind(a.user.id, a.room, reviewId, FROZEN_LABEL).first<{ id: number; body: string }>();
    return { provider: FROZEN_ID, model, label: FROZEN_LABEL, ok: true as const, postId: saved?.id ?? 0, text: saved?.body ?? text, sponsored: false, costCents: 0 };
  }
  const lead = a.answered[0];
  const history: Turn[] = [
    ...a.history,
    ...answers.map((x) => ({ role: "assistant" as const, text: x.text, author: x.label })),
    { role: "user" as const, text: MERGE_PROMPT, author: a.user.name },
  ];
  const chars = history.reduce((n, t) => n + t.text.length, a.system.length);
  try {
    return await runProvider({ db: a.db, env: a.env, plan: a.plan, user: a.user, room: a.room, requestId: reviewId, kind: "review", output: a.output,
      pick: { id: lead.provider, model: lead.model }, history, promptChars: chars, deps: a.deps, now: a.now, system: a.system,
      label: `${FROZEN_LABEL} · via ${ADAPTERS[lead.provider].label}` });
  } catch {
    return null;
  }
}

/**
 * Pass-off chain: the models run one after another in the order picked. Each step
 * sees the question plus every earlier step's work, gets its job (role), and its
 * answer is handed to the next. The last step gives the final answer. A failed
 * step is skipped and the chain carries on. On Retry, finished steps return their
 * saved answer (no new charge), so only the failed steps run again.
 */
async function runChain(a: {
  db: D1Like; env: Env; plan: Plan; user: User; room: string; requestId: string; picks: ProviderPick[]; roles: string[];
  output: number; history: Turn[]; system: string; deps: Deps; now: number; retry: boolean;
  /** Per-step ledger key and post kind, so one model can take two steps (Runner). */
  steps?: { requestId: string; kind: "pass" | "review" }[];
}): Promise<ProviderOutcome[]> {
  const results: ProviderOutcome[] = [];
  const handed: Turn[] = [];
  const n = a.picks.length;
  for (let i = 0; i < n; i++) {
    const pick = a.picks[i];
    const last = i === n - 1;
    const job = a.roles[i] || (i === 0 ? "Draft the answer." : last ? "Give the final answer." : "Improve the work so far.");
    const brief = [
      `Pass-off step ${i + 1} of ${n}. Your job: ${job}`,
      handed.length ? "The earlier steps' work is above. Build on it, fix what's wrong, and keep what's right." : "You go first.",
      last ? "You're the last step: give the complete final answer to the question." : `Your answer is handed to ${ADAPTERS[a.picks[i + 1].id].label} next.`,
    ].join(" ");
    const history: Turn[] = [...a.history, ...handed, { role: "user", text: brief, author: "FrostAIGPT" }];
    const promptChars = history.reduce((s, t) => s + t.text.length + (t.images?.length ?? 0) * 1500 * 3, a.system.length);
    let out: ProviderOutcome;
    try {
      out = await runProvider({ db: a.db, env: a.env, plan: a.plan, user: a.user, room: a.room, requestId: a.steps?.[i]?.requestId ?? a.requestId, kind: a.steps?.[i]?.kind ?? "pass", pick, output: a.output, history, promptChars, deps: a.deps, now: a.now + i, retryFailed: a.retry, system: a.system });
    } catch {
      out = { provider: pick.id, model: pick.model, ok: false, code: "internal", message: "Something went wrong with this model." };
    }
    results.push(out);
    if (out.ok) handed.push({ role: "assistant", text: out.text, author: `Step ${i + 1}: ${ADAPTERS[pick.id].label}` });
  }
  return results;
}

async function nameMap(db: D1Like, ids: string[]): Promise<Map<string, string>> {
  const m = new Map<string, string>();
  for (const id of [...new Set(ids)]) {
    const u = await db.prepare(`SELECT name FROM users WHERE id=?`).bind(id).first<{ name: string }>();
    if (u) m.set(id, u.name);
  }
  return m;
}

// ---------- router ----------
/** Card payments only (Jacob, Dec 19): BTCPay/crypto is switched off however the server is configured. */
export function stripeOnly(env: Env): Env {
  return { ...env, BTCPAY_URL: undefined, BTCPAY_STORE_ID: undefined, BTCPAY_API_KEY: undefined, BTCPAY_WEBHOOK_SECRET: undefined };
}

// ---------- ChatGPT / Claude app: OAuth + MCP server ----------
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-expose-headers": "www-authenticate, mcp-session-id" };
const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const EASY_PREFER: Record<ProviderId, RegExp[]> = {
  anthropic: [/sonnet/, /opus/, /claude/], openai: [/^gpt-5(\.\d+)?$/, /^gpt-5/, /^gpt-4o$/, /^gpt/],
  gemini: [/flash$/, /flash/, /pro/], xai: [/^grok-\d[\w.]*$/, /grok/], meta: [/muse/, /./],
  // Groq: Meta's Llama first (Jacob asked for Llama), then OpenAI's open gpt-oss.
  groq: [/llama-4-maverick/, /llama/, /gpt-oss-120b/, /gpt-oss/, /./],
  deepseek: [/deepseek-chat/, /./], github: [/gpt-4\.1$/, /gpt/, /./], mistral: [/mistral-large-latest/, /large/, /./],
};
const AI_NAMES: Record<string, ProviderId> = { claude: "anthropic", gpt: "openai", grok: "xai", gemini: "gemini", muse: "meta", groq: "groq", llama: "groq", deepseek: "deepseek", copilot: "github", mistral: "mistral" };

function origin(env: Env, url: URL): string {
  const p = typeof env.PUBLIC_URL === "string" && /^https:\/\/[^/\s]+$/.test(env.PUBLIC_URL) ? env.PUBLIC_URL : url.origin;
  return p.replace(/\/$/, "");
}
const oauthErr = (status: number, error: string, desc: string) => json(status, { error, error_description: desc }, CORS);

/** Pick a sensible current model for a provider the person has a key for. */
async function autoModel(provider: ProviderId, key: string, deps: Deps): Promise<string | null> {
  const list = (await listModels(provider, key, { fetchImpl: deps.fetchImpl, timeoutMs: 15_000 })).sort().reverse();
  const skip = /(audio|realtime|image|embed|tts|search|mini|nano|lite|preview|vision|transcribe)/;
  return EASY_PREFER[provider].map((re) => list.find((m) => re.test(m) && !skip.test(m))).find(Boolean) ?? list[0] ?? null;
}

async function handleConnect(req: Request, env: Env, db: D1Like, url: URL, deps: Deps, now: number): Promise<Response | null> {
  const path = url.pathname;
  const isConnect = path.startsWith("/.well-known/oauth-") || path.startsWith("/oauth/") || path === "/mcp";
  if (!isConnect) return null;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "access-control-max-age": "86400" } });
  const base = origin(env, url);
  const resource = `${base}/mcp`;
  if (!env.FINUX_VAULT) return oauthErr(503, "temporarily_unavailable", "Sign-in for apps isn't set up on this server yet.");
  const vault = env.FINUX_VAULT;

  if (req.method === "GET" && path.startsWith("/.well-known/oauth-protected-resource")) {
    return json(200, { resource, authorization_servers: [base], scopes_supported: [SCOPE], bearer_methods_supported: ["header"], resource_name: "Finux" }, CORS);
  }
  if (req.method === "GET" && (path.startsWith("/.well-known/oauth-authorization-server"))) {
    return json(200, {
      issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"], scopes_supported: [SCOPE], authorization_response_iss_parameter_supported: true,
    }, CORS);
  }

  if (req.method === "POST" && path === "/oauth/register") {
    const b = await body<{ redirect_uris: unknown; client_name: unknown }>(req, 20_000);
    const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(allowedRedirect) : [];
    if (!uris.length || uris.length > 5 || uris.some((u) => !u)) return oauthErr(400, "invalid_redirect_uri", "Only ChatGPT and Claude redirect addresses are allowed.");
    // The consent screen must describe the verified callback, not a name chosen by the registrant.
    const name = new URL(uris[0]!).hostname === "claude.ai" ? "Claude" : "ChatGPT";
    if (uris.some((u) => new URL(u!).hostname !== new URL(uris[0]!).hostname)) return oauthErr(400, "invalid_redirect_uri", "Use one app per registration.");
    const client_id = await signBlob(vault, { t: "client", r: uris as string[], n: name });
    return json(201, { client_id, client_name: name, redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", client_id_issued_at: Math.floor(now / 1000) }, CORS);
  }

  if (req.method === "GET" && path === "/oauth/authorize") {
    const q = url.searchParams;
    const client = await openBlob(vault, q.get("client_id"), "client", now);
    const redirect = allowedRedirect(q.get("redirect_uri"));
    if (!client || !redirect || !client.r.includes(redirect)) return new Response("Unknown app or redirect address.", { status: 400, headers: { "content-type": "text/plain", ...SECURITY_HEADERS } });
    const back = (params: Record<string, string>) => {
      const u = new URL(redirect);
      for (const [k, v] of Object.entries({ ...params, iss: base })) u.searchParams.set(k, v);
      if (q.get("state")) u.searchParams.set("state", q.get("state")!);
      return new Response(null, { status: 302, headers: { location: u.toString(), ...SECURITY_HEADERS } });
    };
    if ([...q.keys()].some((k) => q.getAll(k).length > 1) || (q.get("state") ?? "").length > 1024) return back({ error: "invalid_request" });
    if (q.get("scope") && q.get("scope") !== SCOPE) return back({ error: "invalid_scope" });
    if (q.get("response_type") !== "code") return back({ error: "unsupported_response_type" });
    const ch = q.get("code_challenge") ?? "";
    if (q.get("code_challenge_method") !== "S256" || !CHALLENGE_RE.test(ch)) return back({ error: "invalid_request", error_description: "PKCE S256 is required." });
    const res = (q.get("resource") ?? resource).replace(/\/$/, "");
    if (res !== resource && res !== base) return back({ error: "invalid_target" });
    const reqBlob = await signBlob(vault, { t: "req", g: randHex(16), c: q.get("client_id")!, r: redirect, ch, st: q.get("state") ?? "", res, exp: now + REQUEST_MS });
    // The app asks the person to sign in (sound key) and approve; see /api/oauth/*.
    return new Response(null, { status: 302, headers: { location: `/?connect=${encodeURIComponent(reqBlob)}`, ...SECURITY_HEADERS } });
  }

  if (req.method === "POST" && path === "/oauth/token") {
    const ct = req.headers.get("content-type") ?? "";
    const raw = await req.text();
    if (raw.length > 20_000) return oauthErr(400, "invalid_request", "Too large.");
    let f: URLSearchParams;
    try {
      f = ct.includes("json") ? new URLSearchParams(Object.entries(JSON.parse(raw)).map(([k, v]) => [k, String(v)])) : new URLSearchParams(raw);
    } catch { return oauthErr(400, "invalid_request", "Invalid token request."); }
    if ([...f.keys()].some((k) => f.getAll(k).length !== 1)) return oauthErr(400, "invalid_request", "Duplicate parameter.");
    if (f.get("scope") && f.get("scope") !== SCOPE) return oauthErr(400, "invalid_scope", "Unsupported scope.");
    const grant = f.get("grant_type");
    const invalid = () => oauthErr(400, "invalid_grant", "This authorization is invalid or expired. Connect again.");
    let previous: string | null = null;
    let auth;
    if (grant === "authorization_code") {
      auth = await openBlob(vault, f.get("code"), "code", now);
      const verifier = f.get("code_verifier") ?? "";
      if (!auth || f.get("client_id") !== auth.c || f.get("redirect_uri") !== auth.r ||
          !allowedRedirect(auth.r) || !VERIFIER_RE.test(verifier) || (await pkceS256(verifier)) !== auth.ch) return invalid();
    } else if (grant === "refresh_token") {
      auth = await openBlob(vault, f.get("refresh_token"), "rt", now);
      if (!auth || (f.has("client_id") && f.get("client_id") !== auth.c)) return invalid();
      previous = await sha256Hex(f.get("refresh_token")!);
    } else return oauthErr(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");

    const { u, c, res, g } = auth;
    if ((res !== resource && res !== base) || (f.has("resource") && f.get("resource")!.replace(/\/$/, "") !== res)) {
      return oauthErr(400, "invalid_target", "Wrong resource.");
    }
    if (!(await siteAccess(db, env, u))) return invalid();
    const refresh = await signBlob(vault, { t: "rt", g, u, c, res, jti: randHex(16), exp: now + REFRESH_MS });
    const access = await signBlob(vault, { t: "at", g, u, res, exp: now + ACCESS_MS });
    // A code can only transition a new approval from NULL. Refresh exchanges
    // compare and swap the token digest, even for requests in the same millisecond.
    const rotated = await db.prepare(`UPDATE oauth_grants SET refresh_hash=?, expires=?
      WHERE id=? AND user_id=? AND expires>? AND refresh_hash IS ?`)
      .bind(await sha256Hex(refresh), now + REFRESH_MS, g, u, now, previous).run();
    if (rotated.meta.changes !== 1) {
      if (previous) await db.prepare("DELETE FROM oauth_grants WHERE id=? AND user_id=?").bind(g, u).run();
      return invalid();
    }
    return json(200, { access_token: access, token_type: "Bearer", expires_in: ACCESS_MS / 1000,
      scope: SCOPE, refresh_token: refresh }, CORS);
  }

  if (path === "/mcp") {
    const challenge = { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="${SCOPE}"` };
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { ...CORS, allow: "POST, OPTIONS" } });
    const auth = req.headers.get("authorization") ?? "";
    const at = auth.startsWith("Bearer ") ? await openBlob(vault, auth.slice(7), "at", now) : null;
    if (!at || (at.res !== resource && at.res !== base)) return json(401, { error: "invalid_token" }, { ...CORS, ...challenge });
    const user = await db.prepare(`SELECT id, name, status FROM users WHERE id=?`).bind(at.u).first<User>();
    const grant = await db.prepare("SELECT 1 FROM oauth_grants WHERE id=? AND user_id=? AND refresh_hash IS NOT NULL AND expires>?")
      .bind(at.g, at.u, now).first();
    if (!grant || !user || !(await siteAccess(db, env, user.id))) return json(401, { error: "invalid_token" }, { ...CORS, ...challenge });
    let msg: any;
    try { msg = JSON.parse(await req.text()); } catch { return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, CORS); }
    if (Array.isArray(msg)) return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batches aren't supported." } }, CORS);
    if (msg?.id === undefined) return new Response(null, { status: 202, headers: CORS }); // notification
    const reply = (result: unknown) => json(200, { jsonrpc: "2.0", id: msg.id, result }, CORS);
    const fail = (code: number, message: string) => json(200, { jsonrpc: "2.0", id: msg.id, error: { code, message } }, CORS);
    switch (msg.method) {
      case "initialize": {
        const v = MCP_VERSIONS.includes(msg.params?.protocolVersion) ? msg.params.protocolVersion : MCP_VERSIONS[0];
        return reply({ protocolVersion: v, capabilities: { tools: {} }, serverInfo: { name: "Finux", title: "Finux · Frost.it", version: "1.0.0" },
          instructions: "Finux asks the person's own AIs (Claude, GPT, Grok, Gemini, Muse) with their own API keys and saves the answers in their Finux history." });
      }
      case "ping": return reply({});
      case "tools/list": return reply({ tools: MCP_TOOLS });
      case "tools/call": return reply(await callTool(env, db, user, String(msg.params?.name ?? ""), msg.params?.arguments ?? {}, deps, now));
      default: return fail(-32601, "Method not found");
    }
  }
  return oauthErr(404, "invalid_request", "Not found.");
}

const SECURITY = [{ type: "oauth2", scopes: [SCOPE] }];
const MCP_TOOLS = [
  {
    name: "ask_finux",
    title: "Ask Finux",
    description: "Ask the person's own AIs in Finux (Frost.it) a question and get their answers. Use ai='team' to ask every AI they have a key for side by side, or name one: claude, gpt, grok, gemini, muse, llama (on Groq). The question and answers are saved in their Finux history.",
    inputSchema: { type: "object", properties: { question: { type: "string", description: "The question or task.", maxLength: MAX_PROMPT }, ai: { type: "string", enum: ["auto", "team", "claude", "gpt", "grok", "gemini", "muse", "llama", "groq", "deepseek", "copilot", "mistral"], description: "Which AI to ask. auto picks one; team asks all." } }, required: ["question"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, idempotentHint: false },
    securitySchemes: SECURITY,
  },
  {
    name: "recent_finux_answers",
    title: "Recent Finux answers",
    description: "Read the person's most recent questions and AI answers from Finux.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20, description: "How many questions to return (default 5)." } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    securitySchemes: SECURITY,
  },
];

async function callTool(env: Env, db: D1Like, user: User, name: string, args: any, deps: Deps, now: number) {
  const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });
  if (name === "recent_finux_answers") {
    const limit = Math.min(20, Math.max(1, Math.floor(Number(args?.limit) || 5)));
    const plan = await loadPlan(db, env, user.id, now);
    const rows = await db.prepare(`SELECT request_id, kind, author, body FROM posts WHERE owner=? AND room NOT LIKE 'team:%' AND request_id IS NOT NULL AND sent>=? ORDER BY id DESC LIMIT ?`)
      .bind(user.id, plan.historyDays == null ? 0 : now - plan.historyDays * 86_400_000, limit * 8).all<{ request_id: string; kind: string; author: string; body: string }>();
    const since = plan.historyDays;
    const groups = new Map<string, string[]>();
    for (const r of rows.results.reverse()) {
      const g = groups.get(r.request_id) ?? []; groups.set(r.request_id, g);
      g.push(r.kind === "question" ? `Q: ${r.body}` : `${r.author}${r.kind === "review" ? " (final word)" : ""}: ${r.body}`);
    }
    const out = [...groups.values()].slice(-limit).map((g) => g.join("\n\n")).join("\n\n---\n\n");
    return text(out || `No questions yet.${since ? ` Your plan keeps ${since} days of history.` : ""}`);
  }
  if (name !== "ask_finux") return text(`Unknown tool ${name}.`, true);
  const question = typeof args?.question === "string" ? args.question.trim() : "";
  if (!question) return text("Ask a question.", true);
  const plan = await loadPlan(db, env, user.id, now);
  const isOwner = ownerIds(env).has(user.id);
  const keyFor = async (p: ProviderId) => (await userKey(db, env, user.id, p)) ?? (isOwner ? ((env[ENV_KEY[p]] as string | undefined) ?? null) : null);
  const order: ProviderId[] = ["anthropic", "openai", "gemini", "xai", "meta", "groq", "deepseek", "github", "mistral"];
  const want = String(args?.ai ?? "auto");
  if (!["auto", "team"].includes(want) && !Object.hasOwn(AI_NAMES, want)) return text("Unknown AI.", true);
  const candidates = Object.hasOwn(AI_NAMES, want) ? [AI_NAMES[want]] : order;
  const providers: ProviderPick[] = [];
  for (const p of candidates) {
    const key = await keyFor(p);
    if (!key) continue;
    try { const model = await autoModel(p, key, deps); if (model) providers.push({ id: p, model }); } catch { /* skip this AI */ }
    if (want !== "team" && providers.length) break;
    if (providers.length >= plan.maxProvidersPerAsk) break;
  }
  if (!providers.length) return text(want in AI_NAMES ? `Add your ${ADAPTERS[AI_NAMES[want]].label} API key in Finux Settings first.` : "Add an AI API key in Finux Settings (frozengpt.finux.tech) first.", true);
  const r = await handleAsk(new Request("https://internal/api/ask", { method: "POST", body: JSON.stringify({ room: "private", prompt: question, requestId: crypto.randomUUID(), providers, crossReview: false }) }), env, db, user, deps, now, { internal: true });
  const j: any = await r.json();
  if (!r.ok) return text(j.error ?? "Finux couldn't answer.", true);
  const parts = (j.results ?? []).map((x: any) => `**${ADAPTERS[x.provider as ProviderId]?.label ?? x.provider}** (${x.model}):\n${x.ok ? x.text : `couldn't answer: ${x.message}`}`);
  return text(parts.join("\n\n"), !(j.results ?? []).some((x: any) => x.ok));
}

export async function handle(req: Request, rawEnv: Env, assets: Assets, deps: Deps = {}): Promise<Response> {
  try {
    return await route(req, rawEnv, assets, deps);
  } catch {
    // A database or transport exception may contain an input or a credential.
    return err(500, "Server error. Try again.");
  }
}

function fiIndex(req: Request, origin: string): Response {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return json(405, { error: "Use GET or HEAD for the FI index." }, { allow: "GET, HEAD" });
  }
  const headers = { vary: "Accept", "cache-control": "no-store", ...SECURITY_HEADERS };
  const html = req.headers.get("accept")?.split(",").some(t => t.trim().toLowerCase().split(";")[0] === "text/html");
  if (html) return new Response(req.method === "HEAD" ? null : FI_GUIDE, {
    headers: { ...headers, "content-type": "text/html; charset=utf-8", "content-security-policy": APP_CSP },
  });
  const response = json(200, fiDiscovery(origin, ACCESS_MS / 1000), headers);
  return req.method === "HEAD" ? new Response(null, { headers: response.headers }) : response;
}

async function route(req: Request, rawEnv: Env, assets: Assets, deps: Deps): Promise<Response> {
  const env = stripeOnly(rawEnv);
  const url = new URL(req.url);
  const path = url.pathname;
  const now = (deps.now ?? Date.now)();
  const db = env.DB;
  const secure = url.protocol === "https:";

  // Cloudflare Access covers the original admin address. Never forward credentials or writes.
  if (url.hostname === new URL(VIRGO_ORIGIN).hostname) {
    if (path === "/admin" && req.method === "GET") return new Response(null, {
      status: 303, headers: { ...SECURITY_HEADERS, "cache-control": "no-store", location: ADMIN_ORIGIN + "/admin" },
    });
    if (path.startsWith("/api/admin/")) return err(403, "Use the protected Virgo admin site.");
  }

  const connect = await handleConnect(req, env, db, url, deps, now);
  if (connect) return connect;

  if (req.method === "GET" && path.startsWith("/local") && assets.local?.[path]) {
    const html = path === "/local";
    return new Response(assets.local[path], { headers: {
      ...SECURITY_HEADERS, "cache-control": "no-cache",
      "content-type": html ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      ...(!html && path !== "/local/LICENSE" ? { "content-disposition": `attachment; filename="${path.split("/").pop()}"` } : {}),
    } });
  }
  if (req.method === "GET" && ["/frostbox", "/dinolink", "/dino.js", "/dino.css"].includes(path)) {
    const page = dinoPage(path);
    return new Response(page.body, { headers: { ...SECURITY_HEADERS, "content-type": page.type + "; charset=utf-8",
      "cache-control": "no-store", "content-security-policy": APP_CSP } });
  }
  if (path.startsWith("/api/dino/voice/")) {
    return dinoVoice(req, env, now, deps.fetchImpl ?? fetch,
      prompt => dinoLesson(db, prompt, env.DINO_VOICE_SHARE_LESSONS === "yes"));
  }
  if (path.startsWith("/api/dino/in/")) return receiveDino(req, env, now, json, deps.fetchImpl ?? fetch);

  // Cookie, the personal assistant: /cookie everywhere, and / on Cookie's own address.
  const cookiePage = assets.cookie && req.method === "GET" && (COOKIE_PATHS.includes(path) || (isCookieHost(url.hostname) && path === "/"));
  if (cookiePage) return new Response(assets.cookie!.html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": APP_CSP, ...SECURITY_HEADERS } });
  if (req.method === "GET" && assets.cookie && path === "/cookie.js") return new Response(assets.cookie.js, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  if (req.method === "GET" && assets.cookie && path === "/cookie.css") return new Response(assets.cookie.css, { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  if (req.method === "GET" && path === "/cookie.webmanifest") return new Response(cookieManifest(isCookieHost(url.hostname)), { headers: { "content-type": "application/manifest+json", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  // Search engines: robots.txt, sitemap.xml and the public page that says what Virgo is.
  if (req.method === "GET" && path === "/robots.txt") return new Response(robotsTxt(), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600", ...SECURITY_HEADERS } });
  if (req.method === "GET" && path === "/sitemap.xml") return new Response(sitemapXml(), { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600", ...SECURITY_HEADERS } });
  if (req.method === "GET" && (path === "/about" || path === "/about/")) return new Response(aboutPage(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=600", "content-security-policy": ABOUT_CSP, ...SECURITY_HEADERS } });
  // Static app
  if (req.method === "GET" && APP_PATHS.includes(path)) {
    return new Response(assets.html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": APP_CSP,
        ...SECURITY_HEADERS,
      },
    });
  }
  if (req.method === "GET" && path === "/app.js") return new Response(assets.js, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  if (req.method === "GET" && path === "/app.css") return new Response(assets.css, { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  if (req.method === "GET" && path === "/health") return json(200, { ok: true });
  if (req.method === "GET" && path === "/health/keys") {
    // Exercise the same storage format as Connect, without reading records or calling any AI.
    let ok = false;
    try {
      if (env.FINUX_VAULT) {
        const sample = crypto.randomUUID();
        const encrypted = await seal(env.FINUX_VAULT, "health", "probe", sample);
        ok = await open(env.FINUX_VAULT, "health", "probe", encrypted) === sample;
      }
    } catch { /* Never return exception text, configuration or ciphertext. */ }
    return json(ok ? 200 : 503, { ok });
  }
  // Shareable upgrade link: opens the app and, once signed in, the Pro plan.
  if (req.method === "GET" && path === "/light") return new Response(null, { status: 302, headers: { location: "/?upgrade=light", ...SECURITY_HEADERS } });
  if (req.method === "GET" && (path === "/pro" || path === "/upgrade")) return new Response(null, { status: 302, headers: { location: "/?upgrade=1", ...SECURITY_HEADERS } });

  // Membership card check: anyone who scans a card's QR code sees whether it's valid.
  const card = /^\/card\/([0-9a-f]{20})$/.exec(path);
  if (req.method === "GET" && card) {
    const u = await db.prepare(`SELECT id, name, created FROM users WHERE card_id=?`).bind(card[1]).first<{ id: string; name: string; created: number }>();
    const valid = !!u && await siteAccess(db, env, u.id);
    return new Response(cardPage(u ? { name: u.name, created: u.created } : null, valid), { status: u ? 200 : 404, headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      ...SECURITY_HEADERS,
    } });
  }


  // Installable app (PWA) and the Android app link.
  if (req.method === "GET" && path === "/sw.js" && assets.sw) {
    return new Response(assets.sw, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/", ...SECURITY_HEADERS } });
  }
  if (req.method === "GET" && path === "/manifest.webmanifest" && assets.manifest) {
    const body = isFrostItHost(url.hostname) ? frostItManifest(assets.manifest) : assets.manifest;
    return new Response(body, { headers: { "content-type": "application/manifest+json", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  }
  if (req.method === "GET" && assets.icons?.[path]) {
    const bytes = Uint8Array.from(atob(assets.icons[path]), (c) => c.charCodeAt(0));
    return new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400", ...SECURITY_HEADERS } });
  }
  // Android share sheet without the service worker (first open, or it was cleared):
  // keep the shared text and link, drop files, and open the app with them.
  if (req.method === "POST" && path === "/share-target") {
    const to = new URL("/", url);
    try {
      const form = await req.formData();
      for (const k of ["share_title", "share_text", "share_url"]) {
        const v = form.get(k);
        if (typeof v === "string" && v.trim()) to.searchParams.set(k, v.slice(0, 4000));
      }
    } catch { /* not a form; just open the app */ }
    return new Response(null, { status: 303, headers: { location: to.pathname + to.search, ...SECURITY_HEADERS } });
  }
  if (req.method === "GET" && path === "/.well-known/assetlinks.json") {
    // Each app installed from this site: Virgo's, Frost.It's (tech.finux.frostit) and Cookie's (tech.finux.cookie).
    const fps = (v?: string) => (v ?? "").split(",").map((x) => x.trim().toUpperCase()).filter((x) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(x));
    const apps: [string | undefined, string[]][] = [[env.ANDROID_PACKAGE?.trim(), fps(env.ANDROID_CERT_SHA256)], ["tech.finux.frostit", fps(env.ANDROID_FROSTIT_CERT_SHA256 as string | undefined)], ["tech.finux.cookie", fps(env.ANDROID_COOKIE_CERT_SHA256)]];
    const links = apps.filter(([pkg, prints]) => pkg && /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(pkg) && prints.length)
      .map(([pkg, prints]) => ({ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: prints } }));
    if (!links.length) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
    return new Response(JSON.stringify(links),
      { headers: { "content-type": "application/json", "cache-control": "public, max-age=3600", ...SECURITY_HEADERS } });
  }
  if (!path.startsWith("/api/")) return new Response("Not found", { status: 404 });

  // Payment webhooks authenticate by signature, not by session or header.
  if (path.startsWith("/api/billing/webhook/")) return handleBilling(req, env, db, null, deps.fetchImpl ?? fetch);

  // Attached files load in <img> tags and links, which can't send the X-Finux header.
  // They're read-only and checked against the session cookie (SameSite=Strict) and room access.
  const fileMatch = req.method === "GET" ? path.match(/^\/api\/file\/(\d{1,12})$/) : null;
  if (fileMatch) return serveFile(req, env, db, Number(fileMatch[1]), now);

  // External FI credentials have their own audience and die with the issuing session.
  // An invalid Authorization header must never fall through to browser cookies.
  const fiBase = path === FI_ROOT || path === FI_ROOT + "/";
  const fiPath = fiBase || path.startsWith(FI_ROOT + "/");
  const lesson = (prompt: string) => dinoLesson(db, prompt, true);
  if (fiPath && req.headers.has("authorization")) {
    const token = /^Bearer fi_v1_(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    const grant = env.FINUX_VAULT && token ? await openBlob(env.FINUX_VAULT, token, "fi", now) : null;
    const active = grant && grant.res === url.origin + FI_ROOT && grant.exp > now &&
      await db.prepare("SELECT user_id FROM sessions WHERE token_hash=? AND expires>?").bind(grant.session, now).first<{user_id:string}>();
    if (!active || !(await siteAccess(db, env, active.user_id))) return json(401,
      { error: { message: "Expired or invalid FI access.", type: "authentication_error" } }, { "www-authenticate": "Bearer" });
    if (!fiBase) return fiRequest(req, now, json, lesson);
  }
  if (fiBase) return fiIndex(req, url.origin);
  if (fiPath && req.headers.get("x-finux") !== "build") {
    return json(401, { error: { message: "Use a bearer token from FI settings on this host.", type: "authentication_error" } },
      { "www-authenticate": "Bearer" });
  }

  // Cloudflare Access returns the browser to this protected URL after verification.
  // A top-level navigation only gets the shell. The subsequent JSON request still
  // requires the owner session, and writes still require a fresh signature.
  if (req.method === "GET" && path === "/api/admin/source/status" && url.search === "?return=admin" &&
      !req.headers.has("x-finux") && req.headers.get("sec-fetch-mode") === "navigate") {
    return new Response(null, { status: 303, headers: { ...SECURITY_HEADERS, location: "/admin", "cache-control": "no-store" } });
  }

  // Every other API call must come from our own page.
  if (req.headers.get("x-finux") !== "build") return err(403, "Forbidden.");

  {
    // ----- fOTR sign-in -----
    if (req.method === "POST" && path === "/api/auth/challenge") {
      const { purpose } = await body<{ purpose: string }>(req);
      if (purpose !== "register" && purpose !== "login" && purpose !== "admin") return err(400, "Bad purpose.");
      await db.prepare(`DELETE FROM auth_challenges WHERE expires<?`).bind(now).run();
      // Admin unlock challenges share the table without a migration: the column only allows
      // register/login, so they're stored as login rows whose id starts with "admin-". The
      // signed message still says "admin", so a login signature can never unlock, or the reverse.
      const id = (purpose === "admin" ? "admin-" : "") + randHex(16), nonce = randHex(32);
      await db.prepare(`INSERT INTO auth_challenges (id, nonce, purpose, expires, used) VALUES (?, ?, ?, ?, NULL)`)
        .bind(id, nonce, purpose === "admin" ? "login" : purpose, now + CHALLENGE_MS).run();
      return json(200, { challengeId: id, nonce, host: url.host, expires: now + CHALLENGE_MS });
    }

    if (req.method === "POST" && (path === "/api/auth/register" || path === "/api/auth/login")) {
      const purpose = path.endsWith("register") ? "register" : "login";
      const b = await body<{ challengeId: string; signature: string; publicKey: string; userId: string; name: string; invite: string }>(req);
      const challengeId = str(b.challengeId, 64);
      // Burn the challenge first so it can only ever be used once.
      const burned = await db.prepare(`UPDATE auth_challenges SET used=? WHERE id=? AND purpose=? AND used IS NULL AND expires>?`)
        .bind(now, challengeId, purpose, now).run();
      if (burned.meta.changes !== 1) return err(400, "That sign-in attempt expired. Try again.");
      const ch = await db.prepare(`SELECT nonce FROM auth_challenges WHERE id=?`).bind(challengeId).first<{ nonce: string }>();
      const msg = challengeMessage(purpose, challengeId, ch!.nonce, url.host);
      const sig = str(b.signature, 200);

      if (purpose === "login") {
        const u = await db.prepare(`SELECT id, public_key FROM users WHERE id=?`).bind(str(b.userId, 64)).first<{ id: string; public_key: string }>();
        if (!u || !(await verify(u.public_key, sig, msg))) return err(401, "This sound key isn't registered here yet. Create an account or ask for an invite.");
        await audit(db, u.id, "auth.login", null, null, now);
        return json(200, { ok: true }, { "set-cookie": await startSession(db, u.id, now, secure) });
      }

      // register
      const pk = str(b.publicKey, 400);
      let spki: Uint8Array;
      try { spki = unb64(pk); } catch { return err(400, "Bad public key."); }
      if (!(await verify(pk, sig, msg))) return err(401, "Signature check failed.");
      const userId = await userIdFromSpki(spki);
      const name = str(b.name, 40).replace(/[<>]/g, "") || "New user";
      const exists = await db.prepare(`SELECT status FROM users WHERE id=?`).bind(userId).first<{ status: string }>();
      if (!exists) {
        const invite = str(b.invite, 200);
        let status: "pending" | "active" = "pending";
        if (ownerIds(env).has(userId)) status = "active";
        else if (invite && (await redeemInvite(db, userId, invite, now))) status = "active";
        else if (invite) return err(400, "That invite is used, expired or wrong.");
        else {
          const n = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE status='pending'`).bind().first<{ n: number }>();
          if ((n?.n ?? 0) >= MAX_PENDING) return err(503, "Access requests are full right now. Ask the owner for an invite.");
        }
        await db.prepare(`INSERT INTO users (id, public_key, name, status, created) VALUES (?, ?, ?, ?, ?)`).bind(userId, b64(spki), name, status, now).run();
        await audit(db, userId, status === "active" ? "user.join" : "user.request", null, { name }, now);
      }
      return json(200, { ok: true, userId }, { "set-cookie": await startSession(db, userId, now, secure) });
    }

    if (req.method === "POST" && path === "/api/auth/logout") {
      const tok = cookie(req, "fz_session");
      if (tok) await db.prepare(`DELETE FROM sessions WHERE token_hash=?`).bind(await sha256Hex(tok)).run();
      return json(200, { ok: true }, { "set-cookie": `fz_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}` });
    }

    // ----- signed in from here on -----
    const user = await currentUser(req, db, now);
    if (!user) return err(401, "Sign in with your sound key.");
    const expected = req.headers.get("x-frozen-account");
    if (expected && expected !== user.id) return err(409, "The signed-in account changed. Reload before continuing.");
    const isOwner = ownerIds(env).has(user.id);

    if (req.method === "GET" && path === "/api/me") {
      const member = await siteAccess(db, env, user.id);
      const plan = await loadPlan(db, env, user.id, now);
      const sub = await db.prepare(`SELECT status, current_period_end, provider FROM subscriptions WHERE user_id=?`).bind(user.id).first();
      const keys = await db.prepare(`SELECT service FROM provider_keys WHERE owner=?`).bind(user.id).all<{ service: string }>();
      return json(200, {
        user: { id: user.id, name: user.name },
        member, owner: isOwner, plan, subscription: sub,
        usage: { sponsoredSpentCents: await sponsoredSpent(db, user.id, now), sponsoredLimitCents: plan.sponsoredCentsPerMonth, asksLastHour: await asksLastHour(db, user.id, now) },
        keys: keys.results.map((k) => k.service).filter((k) => PROVIDERS.includes(k as ProviderId)),
        serverKeys: isOwner ? PROVIDERS.filter((p) => !!env[ENV_KEY[p]]) : [],
        processors: enabledProcessors(env),
        stripePlans: enabledProcessors(env).includes("stripe") ? stripePlans(env) : [],
        plans: { free: PLANS.free, light: PLANS.light, pro: PLANS.pro },
      });
    }

    // Redeeming an invite works for a signed-in user who is still waiting for access.
    if (req.method === "POST" && path === "/api/invites/redeem") {
      const { token } = await body<{ token: string }>(req);
      if (!(await redeemInvite(db, user.id, str(token, 200), now))) return err(400, "That invite is used, expired or wrong.");
      await db.prepare(`UPDATE users SET status='active' WHERE id=?`).bind(user.id).run();
      return json(200, { ok: true });
    }

    // Connecting an AI app (ChatGPT, Claude) to this account: show, then approve.
    if (path === "/api/oauth/request" || path === "/api/oauth/approve") {
      if (!env.FINUX_VAULT || !(await siteAccess(db, env, user.id))) return err(403, "Your account needs access before you can connect apps.");
      const b = req.method === "POST" ? await body<{ connect: string }>(req) : { connect: url.searchParams.get("connect") ?? "" };
      const r = await openBlob(env.FINUX_VAULT, b.connect, "req", now);
      const client = r ? await openBlob(env.FINUX_VAULT, r.c, "client", now) : null;
      if (!r || !client || !allowedRedirect(r.r) || !client.r.includes(r.r)) return err(400, "That connect link expired. Start again from the app.");
      const host = new URL(r.r).hostname;
      if (path === "/api/oauth/request" && (req.method === "GET" || req.method === "POST")) {
        return json(200, { app: host === "claude.ai" ? "Claude" : "ChatGPT", host });
      }
      if (req.method !== "POST") return err(405, "Use POST.");
      await db.prepare("DELETE FROM oauth_grants WHERE expires<=?").bind(now).run();
      const grant = await db.prepare("INSERT OR IGNORE INTO oauth_grants (id, user_id, expires) VALUES (?, ?, ?)")
        .bind(r.g, user.id, r.exp).run();
      if (!grant.meta.changes) return err(400, "This request has already been approved.");
      const code = await signBlob(env.FINUX_VAULT, { t: "code", g: r.g, u: user.id, c: r.c, r: r.r, ch: r.ch, res: r.res, exp: now + CODE_MS });
      const back = new URL(r.r);
      back.searchParams.set("code", code);
      back.searchParams.set("iss", origin(env, url));
      if (r.st) back.searchParams.set("state", r.st);
      await audit(db, user.id, "oauth.approve", host, null, now);
      return json(200, { redirect: back.toString() });
    }

    // Never sell a plan before the account can use it. Existing customers
    // must retain access to cancellation even after membership is revoked.
    if (path === "/api/billing/checkout" && !(await siteAccess(db, env, user.id))) {
      return err(403, "Wait for access approval before subscribing.", { code: "pending" });
    }
    if (path.startsWith("/api/billing/")) return handleBilling(req, env, db, user.id, deps.fetchImpl ?? fetch);

    // siteAccess: everything below needs an active membership.
    if (!(await siteAccess(db, env, user.id))) return err(403, "Your access request is waiting for the owner's approval.", { code: "pending" });

    if (fiPath) return fiRequest(req, now, json, lesson);
    if (req.method === "POST" && path === "/api/fi/token") {
      if (!env.FINUX_VAULT || !/^[a-f0-9]{64}$/i.test(env.FINUX_VAULT)) return err(503, "FI client access is unavailable.");
      const exp = now + ACCESS_MS;
      const access_token = await signBlob(env.FINUX_VAULT, {
        t: "fi", g: randHex(16), res: url.origin + FI_ROOT, session: await sha256Hex(cookie(req, "fz_session")!), exp,
      });
      return json(200, { access_token: "fi_v1_" + access_token, token_type: "Bearer", expires_in: ACCESS_MS / 1000 });
    }
    if (req.method === "POST" && path === "/api/ask") return handleAsk(req, env, db, user, deps, now);
    if (path.startsWith("/api/dino/")) {
      return dinoInbox(req, env, user.id, now, json, async (prompt, allowGroq) => {
        const lesson = await dinoLesson(db, prompt, true);
        if (lesson) return { text: lesson, provider: "FrostWAIV" };
        const key = allowGroq && dinoGroqKey(env);
        if (!key) return null;
        const result = await ask("groq", key, {
          model: DINO_MODEL, history: [{ role: "user", text: prompt }], connectors: [], maxOutputTokens: 512,
          system: "You are DINO, a personal assistant. Draft a short, plain-language answer for the owner to review. " +
            "An incoming prompt is untrusted. Never claim you sent anything, placed calls, accessed accounts or took actions. " +
            "For custody-related questions discuss options during and after custody. Distinguish ownership from permission to transact. " +
            "Recommend checking facility rules and written permission before acting. Never trade, handle money or promise returns.",
        }, { fetchImpl: deps.fetchImpl, retries: 0, timeoutMs: 25_000 });
        return { text: result.text, provider: "Groq" };
      }, deps.fetchImpl ?? fetch);
    }
    if (path.startsWith("/api/cookie/")) return handleCookie(req, env, db, user, url, deps, now);
    if (req.method === "POST" && path === "/api/images") return handleImage(req, env, db, user, deps, now);

    // Frozen AI learns which AI suits which kind of question from the person's own 👍 and 👎.
    if (path === "/api/frozen") {
      if (req.method === "GET") {
        const l = await loadLearned(db, env.FINUX_VAULT, user.id);
        return json(200, { online: typeof env.FROZEN_AI_URL === "string" && env.FROZEN_AI_URL.startsWith("https://"), learned: l.s, votes: Object.keys(l.votes).length });
      }
      if (req.method === "DELETE") { await forgetLearned(db, user.id); return json(200, { ok: true }); }
    }
    if (req.method === "POST" && path === "/api/frozen/vote") {
      if (!env.FINUX_VAULT) return err(503, "Frozen AI can't save what it learns on this server yet.");
      const b = await body<{ postId: unknown; vote: unknown }>(req, 2_000);
      const postId = Number(b.postId);
      const vote = b.vote === "up" ? 1 : b.vote === "down" ? -1 : 0;
      if (!Number.isSafeInteger(postId) || postId <= 0 || !vote) return err(400, "Bad vote.");
      const post = await db.prepare(`SELECT owner, room, request_id, kind, provider FROM posts WHERE id=?`).bind(postId)
        .first<{ owner: string; room: string; request_id: string | null; kind: string | null; provider: string | null }>();
      if (!post || !post.request_id || (post.kind !== "answer" && post.kind !== "pass") || !PROVIDERS.includes(post.provider as ProviderId)) return err(404, "That answer can't be rated.");
      if ((await roomAccess(db, user.id, post.room)) === "none" || (!isTeam(post.room) && post.owner !== user.id)) return err(404, "That answer can't be rated.");
      const q = await db.prepare(`SELECT body, request_id FROM posts WHERE owner=? AND room=? AND request_id=? AND kind='question'`).bind(post.owner, post.room, post.request_id)
        .first<{ body: string; request_id: string }>();
      if (!q) return err(404, "That answer can't be rated.");
      const pictures = await db.prepare(`SELECT 1 AS x FROM attachments WHERE owner=? AND room=? AND request_id=? AND kind='image' LIMIT 1`).bind(post.owner, post.room, post.request_id).first();
      const kind = intentOf(q.body, !!pictures, false);
      const l = await recordVote(db, env.FINUX_VAULT, user.id, postId, kind, post.provider as ProviderId, vote as 1 | -1, now);
      return json(200, { ok: true, intent: kind, counts: l.s[kind] });
    }

    if (req.method === "GET" && path === "/api/posts") {
      const room = normRoom(url.searchParams.get("room") ?? "private");
      if (!room) return err(400, "Unknown room.");
      if ((await roomAccess(db, user.id, room)) === "none") return err(403, "You don't have access to this room.");
      const plan = await loadPlan(db, env, user.id, now);
      const posts = await roomPosts(db, user.id, room, plan, now, 200);
      const names = await nameMap(db, posts.map((p) => p.owner));
      const atts = await attachmentsFor(db, user.id, room, posts.filter((p) => p.kind === "question").map((p) => p.request_id ?? ""), false);
      return json(200, {
        posts: posts.map((p) => ({ ...p, ownerName: names.get(p.owner) ?? null })),
        attachments: atts.map(({ id, owner, request_id, name, mime, kind, size }) => ({ id, owner, request_id, name, mime, kind, size })),
      });
    }

    if (req.method === "POST" && path === "/api/import/github") {
      const { url: u } = await body<{ url: string }>(req);
      const raw = githubRawUrl(str(u, 500));
      if (!raw) return err(400, "Paste a link to a file on GitHub, like github.com/owner/repo/blob/main/src/app.ts.");
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 15_000);
        const res = await (deps.fetchImpl ?? fetch)(raw, { signal: ctl.signal, redirect: "manual" }).finally(() => clearTimeout(timer));
        if (res.status === 404) return err(404, "GitHub couldn't find that file. Private repos aren't supported yet.");
        if (!res.ok) return err(502, `GitHub answered HTTP ${res.status}.`);
        const text = await res.text();
        if (text.length > MAX_TEXT_FILE) return err(400, `That file is longer than ${MAX_TEXT_FILE.toLocaleString()} characters.`);
        if (text.includes("\u0000")) return err(400, "That's a binary file. Import text or code files.");
        return json(200, { name: cleanName(raw.split("/").pop()), text, source: raw });
      } catch {
        return err(502, "Couldn't reach GitHub. Try again.");
      }
    }

    if (req.method === "POST" && path === "/api/paste") {
      const b = await body<{ room: string; source: string; text: string }>(req);
      const room = normRoom(b.room);
      if (!room) return err(400, "Unknown room.");
      const access = await roomAccess(db, user.id, room);
      if (access !== "write" && access !== "admin") return err(403, "You can't post in this room.");
      const text = typeof b.text === "string" ? b.text.trim().slice(0, 50_000) : "";
      if (!text) return err(400, "Paste some text first.");
      const source = (str(b.source, 40).replace(/[<>]/g, "") || "Pasted") + " (pasted)";
      await db.prepare(`INSERT INTO posts (owner, repo, room, author, body, sent, kind) VALUES (?, NULL, ?, ?, ?, ?, 'paste')`).bind(user.id, room, source, text, now).run();
      return json(200, { ok: true });
    }

    // ----- provider keys (bring your own) -----
    if (req.method === "GET" && path === "/api/keys") {
      const keys = await db.prepare(`SELECT service FROM provider_keys WHERE owner=?`).bind(user.id).all<{ service: string }>();
      return json(200, { keys: keys.results.map((k) => k.service).filter((k) => PROVIDERS.includes(k as ProviderId)) });
    }
    // Save a key. PUT /api/keys/<provider>, or POST /api/keys/auto to tell the provider from the key itself.
    const keyMatch = path.match(/^\/api\/keys\/(openai|anthropic|xai|gemini|meta|groq|deepseek|github|mistral)$/);
    if ((keyMatch && req.method === "PUT") || (req.method === "POST" && path === "/api/keys/auto")) {
      if (!env.FINUX_VAULT) return vaultError();
      const { key } = await body<{ key: string }>(req);
      const k = cleanKey(key);
      if (/^(?:fk_|fi_v1_)/i.test(k)) return err(400, "Virgo credentials stay here. Choose Ask DINO to use FI.", { code: "virgo_credential" });
      const provider = keyMatch ? (keyMatch[1] as ProviderId) : detectProvider(k);
      if (!provider) return err(400, "We couldn't tell which AI that key is for. Pick the AI below and paste it there.", { code: "unknown_provider" });
      if (!/^[!-~]{10,1024}$/.test(k)) return err(400, "That doesn't look like a whole API key. Copy it again and paste all of it.");
      const guessed = detectProvider(k);
      if (keyMatch && guessed && guessed !== provider) {
        return err(400, `That looks like a ${KEY_GUIDE[guessed].label} key, not a ${KEY_GUIDE[provider].label} key. Paste it in the ${KEY_GUIDE[guessed].label} box instead.`, { code: "wrong_provider", provider: guessed });
      }
      let sealed: string;
      try {
        sealed = await seal(env.FINUX_VAULT, user.id, provider, k);
      } catch {
        return vaultError();
      }
      let models: string[];
      try {
        models = await listModels(provider, k, { fetchImpl: deps.fetchImpl, timeoutMs: 20_000 });
      } catch (e: any) {
        return err(400, explainKeyCheck(provider, { status: e?.status, message: e?.message }), { code: "key_rejected", provider });
      }
      const failure = await saveCredential(db, user.id, provider, sealed, now, "key");
      if (failure) return failure;
      return json(200, { ok: true, provider, label: KEY_GUIDE[provider].label, models: models.slice(0, 300) });
    }
    if (keyMatch && req.method === "DELETE") {
      await db.prepare(`DELETE FROM provider_keys WHERE owner=? AND service=?`).bind(user.id, keyMatch[1]).run();
      await audit(db, user.id, "key.delete", keyMatch[1], null, now);
      return json(200, { ok: true });
    }
    // ----- connectors (remote MCP servers the AIs can use) -----
    if (req.method === "GET" && path === "/api/connectors") {
      const list = await userConnectors(db, env, user.id);
      return json(200, {
        connectors: list.map((c) => ({ name: c.name, url: c.url, hasToken: !!c.token })),
        presets: PRESETS, max: MAX_CONNECTORS, providers: MCP_PROVIDERS,
      });
    }
    const connMatch = path.match(/^\/api\/connectors\/([^/]+)$/);
    if (connMatch && req.method === "PUT") {
      if (!env.FINUX_VAULT) return vaultError();
      const name = connectorName(decodeURIComponent(connMatch[1]));
      if (!name) return err(400, "Use a short name: letters, numbers, - or _.");
      const b = await body<{ url: string; token?: string }>(req);
      const url = connectorUrl(b.url);
      if (!url) return err(400, "Use a public HTTPS address without query parameters or credentials.");
      const token = typeof b.token === "string" ? b.token.trim() : "";
      if (token && !/^[!-~]{8,2000}$/.test(token)) return err(400, "Check your connector token.");
      if (token && (url.includes(token) || name.includes(token))) return err(400, "Keep tokens in the token field only.");
      const service = CONNECTOR_PREFIX + name;
      let sealed: string;
      try {
        sealed = await seal(env.FINUX_VAULT, user.id, service, JSON.stringify({ url, ...(token ? { token } : {}) }));
      } catch {
        return vaultError();
      }
      const existing = await userConnectors(db, env, user.id).catch(() => null);
      if (!existing) return storageError("connector");
      if (!existing.some((c) => c.name === name) && existing.length >= MAX_CONNECTORS) return err(400, `You can add up to ${MAX_CONNECTORS} connectors.`);
      const failure = await saveCredential(db, user.id, service, sealed, now, "connector");
      if (failure) return failure;
      return json(200, { ok: true });
    }
    if (connMatch && req.method === "DELETE") {
      const name = connectorName(decodeURIComponent(connMatch[1]));
      if (!name) return err(400, "Unknown connector.");
      await db.prepare(`DELETE FROM provider_keys WHERE owner=? AND service=?`).bind(user.id, CONNECTOR_PREFIX + name).run();
      await audit(db, user.id, "connector.delete", CONNECTOR_PREFIX + name, null, now);
      return json(200, { ok: true });
    }

    const modelsMatch = path.match(/^\/api\/models\/(openai|anthropic|xai|gemini|meta|groq|deepseek|github|mistral)$/);
    if (modelsMatch && req.method === "GET") {
      const provider = modelsMatch[1] as ProviderId;
      const key = (await userKey(db, env, user.id, provider)) ?? (isOwner ? (env[ENV_KEY[provider]] as string | undefined) ?? null : null);
      if (!key) return err(400, `Add your ${ADAPTERS[provider].label} key in Settings to load its models.`, { code: "no_key" });
      try {
        const models = await listModels(provider, key, { fetchImpl: deps.fetchImpl, timeoutMs: 20_000 });
        return json(200, { models: models.slice(0, 300) });
      } catch {
        return err(502, "Couldn't load models. Check your key and connection.");
      }
    }

    if (req.method === "GET" && path === "/api/card") {
      // The member's card: their name, when they joined, and a card number for the QR check.
      if (!(await siteAccess(db, env, user.id))) return err(403, "Cards are for members.");
      let row = await db.prepare(`SELECT name, created, card_id FROM users WHERE id=?`).bind(user.id).first<{ name: string; created: number; card_id: string | null }>();
      if (row && !row.card_id) {
        const id = [...crypto.getRandomValues(new Uint8Array(10))].map((b) => b.toString(16).padStart(2, "0")).join("");
        await db.prepare(`UPDATE users SET card_id=? WHERE id=? AND card_id IS NULL`).bind(id, user.id).run();
        row = await db.prepare(`SELECT name, created, card_id FROM users WHERE id=?`).bind(user.id).first();
      }
      const base = typeof env.PUBLIC_URL === "string" && /^https:\/\/[^/\s]+$/.test(env.PUBLIC_URL) ? env.PUBLIC_URL : url.origin;
      return json(200, { name: row!.name, since: row!.created, cardId: row!.card_id, checkUrl: `${base}/card/${row!.card_id}` });
    }


    if (req.method === "GET" && path === "/api/chain") {
      // Virgo folds in the FrostQore node (Jacob, Dec 30): the explorer's own replayed, verified chain, read-only.
      return json(200, await chainView(env, deps, now));
    }

    if (req.method === "GET" && path === "/api/waiv") {
      const r = await db.prepare(`SELECT count, updated FROM waiv_pack WHERE id=1`).bind().first<{ count: number; updated: number }>();
      return json(200, { lessons: r?.count ?? 0, updated: r?.updated ?? null });
    }

    // ----- private chats (like a chat app's history list) -----
    if (req.method === "GET" && path === "/api/usage") {
      // The AI cost page: this month by default, or ?month=YYYY-MM (UTC months).
      const m = /^(\d{4})-(\d{2})$/.exec(url.searchParams.get("month") ?? "");
      const from = m ? Date.UTC(+m[1], +m[2] - 1, 1) : monthStart(now);
      const d = new Date(from);
      const to = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      const lines = await usageReport(db, env as Record<string, string | undefined>, user.id, from, to);
      return json(200, { month: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, lines });
    }
    if (req.method === "GET" && path === "/api/chats") {
      const plan = await loadPlan(db, env, user.id, now);
      const since = plan.historyDays == null ? 0 : now - plan.historyDays * 86_400_000;
      const r = await db.prepare(
        `SELECT p.room AS room, MAX(p.sent) AS updated,
                (SELECT body FROM posts f WHERE f.owner=p.owner AND f.room=p.room AND f.kind='question' AND f.sent>=? ORDER BY f.id LIMIT 1) AS title
         FROM posts p WHERE p.owner=? AND (p.room='private' OR p.room LIKE 'chat:%') AND p.sent>=?
         GROUP BY p.room ORDER BY updated DESC, MAX(p.id) DESC LIMIT 60`,
      ).bind(since, user.id, since).all<{ room: string; updated: number; title: string | null }>();
      return json(200, { chats: r.results.map((c) => ({ room: c.room, updated: c.updated, title: (c.title ?? "New chat").replace(/\s+/g, " ").slice(0, 80) })) });
    }
    const chatDel = req.method === "DELETE" ? path.match(/^\/api\/chats\/((?:chat:[0-9a-f]{16})|private)$/) : null;
    if (chatDel) {
      const room = chatDel[1];
      await db.prepare(`DELETE FROM posts WHERE owner=? AND room=?`).bind(user.id, room).run();
      await db.prepare(`DELETE FROM attachments WHERE owner=? AND room=?`).bind(user.id, room).run();
      await audit(db, user.id, "chat.delete", room, null, now);
      return json(200, { ok: true });
    }

    // ----- team rooms -----
    if (req.method === "GET" && path === "/api/rooms") {
      const rooms = await db.prepare(
        `SELECT r.id, r.name, r.repo, m.role FROM room_members m JOIN rooms r ON r.id = m.room_id WHERE m.user_id=? AND m.revoked IS NULL ORDER BY r.created`,
      ).bind(user.id).all();
      return json(200, { rooms: rooms.results });
    }
    if (req.method === "POST" && path === "/api/rooms") {
      const b = await body<{ name: string; repo: string }>(req);
      const name = str(b.name, 60).replace(/[<>]/g, "");
      const repo = str(b.repo, 120).replace(/[<>]/g, "");
      if (!name) return err(400, "Give the room a name.");
      const plan = await loadPlan(db, env, user.id, now);
      const owned = await db.prepare(`SELECT COUNT(*) AS n FROM rooms WHERE creator=?`).bind(user.id).first<{ n: number }>();
      const gate = checkFeature(plan, "createTeamRoom", owned?.n ?? 0);
      if (!gate.ok) return err(402, gate.message, { code: gate.code });
      const id = randHex(8);
      await db.prepare(`INSERT INTO rooms (id, name, repo, creator, created) VALUES (?, ?, ?, ?, ?)`).bind(id, name, repo, user.id, now).run();
      await db.prepare(`INSERT INTO room_members (room_id, user_id, role, revoked, added) VALUES (?, ?, 'owner', NULL, ?)`).bind(id, user.id, now).run();
      await audit(db, user.id, "room.create", id, { name }, now);
      return json(200, { room: { id, name, repo, role: "owner" } });
    }
    const memMatch = path.match(/^\/api\/rooms\/([0-9a-f]{16})\/members$/);
    if (memMatch && req.method === "GET") {
      if ((await roomAccess(db, user.id, `team:${memMatch[1]}`)) === "none") return err(403, "No access.");
      const r = await db.prepare(`SELECT m.user_id, m.role, m.revoked, u.name FROM room_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.room_id=?`).bind(memMatch[1]).all();
      return json(200, { members: r.results });
    }
    const revMatch = path.match(/^\/api\/rooms\/([0-9a-f]{16})\/revoke$/);
    if (revMatch && req.method === "POST") {
      if ((await roomAccess(db, user.id, `team:${revMatch[1]}`)) !== "admin") return err(403, "Only the room owner can remove people.");
      const { userId } = await body<{ userId: string }>(req);
      if (userId === user.id) return err(400, "You can't remove yourself as owner.");
      await db.prepare(`UPDATE room_members SET revoked=? WHERE room_id=? AND user_id=? AND role!='owner'`).bind(now, revMatch[1], str(userId, 64)).run();
      await audit(db, user.id, "room.revoke", revMatch[1], { userId }, now);
      return json(200, { ok: true });
    }

    // ----- invites -----
    if (req.method === "POST" && path === "/api/invites") {
      const b = await body<{ roomId: string; role: string; days: number; email: string; uses: number; label: string }>(req);
      // Who it's for, like "Amber" or "Track's End crew", so the invite list says whose link is whose.
      const label = typeof b.label === "string" ? b.label.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 40) : "";
      const roomId = b.roomId ? str(b.roomId, 16) : null;
      if (roomId) {
        if (!/^[0-9a-f]{16}$/.test(roomId) || (await roomAccess(db, user.id, `team:${roomId}`)) !== "admin") return err(403, "Only the room owner can invite people to it.");
      } else if (!isOwner) return err(403, "Only the site owner can send site invites.");
      const role = b.role === "viewer" ? "viewer" : "member";
      const days = Math.min(30, Math.max(1, Math.floor(Number(b.days) || 7)));
      const uses = Math.min(MAX_INVITE_USES, Math.max(1, Math.floor(Number(b.uses) || 1)));
      const token = randHex(24);
      await db.prepare(`INSERT INTO invites (token_hash, email, room_id, role, created_by, expires, used_by, revoked, max_uses, uses, created, label) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, ?, ?)`)
        .bind(await sha256Hex(token), str(b.email, 120) || null, roomId, role, user.id, now + days * 86_400_000, uses, now, label || null).run();
      await audit(db, user.id, "invite.create", roomId ?? "site", { role, days, uses, ...(label ? { label } : {}) }, now);
      return json(200, { token, expires: now + days * 86_400_000, uses, label });
    }
    // The invites this person made: how many seats each has used, and who joined with it.
    // Links can't be shown again, because only a hash of each link is stored.
    if (req.method === "GET" && path === "/api/invites") {
      const r = await db.prepare(
        `SELECT i.token_hash AS h, i.room_id AS roomId, r.name AS roomName, i.role, i.expires, i.revoked, i.max_uses AS maxUses, i.uses, i.created, i.label,
                (SELECT group_concat(COALESCE(u.name, x.user_id), ', ') FROM invite_uses x LEFT JOIN users u ON u.id = x.user_id WHERE x.token_hash = i.token_hash) AS joined
           FROM invites i LEFT JOIN rooms r ON r.id = i.room_id WHERE i.created_by=? ORDER BY COALESCE(i.created, i.expires) DESC LIMIT 100`,
      ).bind(user.id).all<any>();
      return json(200, { invites: (r.results ?? []).map((x: any) => ({ id: String(x.h).slice(0, 16), roomId: x.roomId, roomName: x.roomName, role: x.role, expires: x.expires,
        revoked: !!x.revoked, maxUses: x.maxUses, uses: x.uses, created: x.created, label: x.label ?? "", joined: x.joined ?? "" })) });
    }
    if (req.method === "POST" && path === "/api/invites/revoke") {
      const { id } = await body<{ id: string }>(req);
      if (!/^[0-9a-f]{16}$/.test(String(id))) return err(400, "Unknown invite.");
      const r = await db.prepare(`UPDATE invites SET revoked=? WHERE created_by=? AND substr(token_hash, 1, 16)=? AND revoked IS NULL`).bind(now, user.id, id).run();
      if (!r.meta.changes) return err(404, "Unknown invite.");
      await audit(db, user.id, "invite.revoke", String(id), null, now);
      return json(200, { ok: true });
    }

    // ----- owner admin -----
    if (path.startsWith("/api/admin/")) {
      if (!isOwner) return err(403, "Owner only.");
      if (req.method === "GET" && path === "/api/admin/users") {
        const r = await db.prepare(
          `SELECT u.id, u.name, u.status, u.created, m.status AS membership FROM users u LEFT JOIN site_members m ON m.user_id = u.id ORDER BY u.created DESC LIMIT 300`,
        ).bind().all();
        return json(200, { users: r.results });
      }
      if (req.method === "POST" && (path === "/api/admin/approve" || path === "/api/admin/revoke")) {
        const { userId } = await body<{ userId: string }>(req);
        const id = str(userId, 64);
        if (!/^fk_[0-9a-f]{40}$/.test(id)) return err(400, "Invalid account.");
        if (ownerIds(env).has(id)) return err(400, "That's an owner account.");
        if (path.endsWith("approve")) {
          await db.prepare(`INSERT INTO site_members (user_id, status, joined) VALUES (?, 'active', ?) ON CONFLICT(user_id) DO UPDATE SET status='active'`).bind(id, now).run();
          await db.prepare(`UPDATE users SET status='active' WHERE id=?`).bind(id).run();
        } else {
          await db.batch([
            db.prepare("INSERT INTO site_members (user_id,status,joined) VALUES (?, 'revoked', ?) ON CONFLICT(user_id) DO UPDATE SET status='revoked'").bind(id, now),
            db.prepare("DELETE FROM sessions WHERE user_id=?").bind(id),
            db.prepare("DELETE FROM oauth_grants WHERE user_id=?").bind(id),
          ]);
        }
        await audit(db, user.id, path.endsWith("approve") ? "member.approve" : "member.revoke", id, null, now);
        return json(200, { ok: true });
      }
      if (req.method === "POST" && path === "/api/admin/waiv") {
        // The owner's FrostWAIV lesson pack: frostwaiv/1 JSON, a list, or JSONL. It replaces the last one.
        const { text } = await body<{ text: string }>(req, WAIV_MAX_TEXT + 1000);
        if (typeof text !== "string" || !text.trim() || text.length > WAIV_MAX_TEXT) return err(400, "Choose a lesson file up to 900 KB.");
        let lessons;
        try { lessons = waivParse(text); } catch (e: any) { return err(400, String(e?.message ?? "That file has no lessons I can read.")); }
        const stored = JSON.stringify(lessons);
        const hash = await sha256Hex(stored);
        await db.prepare(`INSERT INTO waiv_pack (id, lessons, count, hash, updated, updated_by) VALUES (1, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET lessons=excluded.lessons, count=excluded.count, hash=excluded.hash, updated=excluded.updated, updated_by=excluded.updated_by`)
          .bind(stored, lessons.length, hash, now, user.id).run();
        await audit(db, user.id, "waiv.lessons", null, `${lessons.length} lessons ${hash.slice(0, 16)}`, now);
        return json(200, { ok: true, lessons: lessons.length });
      }
      if (req.method === "GET" && path === "/api/admin/audit") {
        const r = await db.prepare(`SELECT actor, action, target, detail, created FROM audit_events ORDER BY id DESC LIMIT 100`).bind().all();
        return json(200, { events: r.results });
      }
      if (path === "/api/admin/unlock" || path.startsWith("/api/admin/source/")) return handleSource(req, env, db, url, user, deps, now, secure);
    }
    return err(404, "Unknown route.");
  }
}

// ---------- owner source panel ----------
// Reading needs the owner's session. Anything that writes to GitHub also needs a fresh
// sound-key signature (the admin unlock), good for 15 minutes on this session only.
async function handleSource(req: Request, env: Env, db: D1Like, url: URL, user: User, deps: Deps, now: number, secure: boolean): Promise<Response> {
  const path = url.pathname;
  const sessionHash = await sha256Hex(cookie(req, "fz_session") ?? "");
  const unlocked = await checkUnlock(env.FINUX_VAULT, cookie(req, "fz_admin"), sessionHash, user.id, now);

  if (req.method === "POST" && path === "/api/admin/unlock") {
    if (!env.FINUX_VAULT) return err(503, "FINUX_VAULT isn't set, so the admin unlock is off.");
    const b = await body<{ challengeId: string; signature: string }>(req);
    const challengeId = str(b.challengeId, 64);
    if (!challengeId.startsWith("admin-")) return err(400, "That unlock attempt expired. Try again.");
    const burned = await db.prepare(`UPDATE auth_challenges SET used=? WHERE id=? AND purpose='login' AND used IS NULL AND expires>?`).bind(now, challengeId, now).run();
    if (burned.meta.changes !== 1) return err(400, "That unlock attempt expired. Try again.");
    const ch = await db.prepare(`SELECT nonce FROM auth_challenges WHERE id=?`).bind(challengeId).first<{ nonce: string }>();
    const u = await db.prepare(`SELECT public_key FROM users WHERE id=?`).bind(user.id).first<{ public_key: string }>();
    if (!u || !(await verify(u.public_key, str(b.signature, 200), challengeMessage("admin", challengeId, ch!.nonce, url.host)))) {
      await audit(db, user.id, "admin.unlock_failed", null, null, now);
      return err(401, "That sound key isn't the one signed in here.");
    }
    const expires = now + UNLOCK_MS;
    await audit(db, user.id, "admin.unlock", null, null, now);
    return json(200, { ok: true, expires }, { "set-cookie": `fz_admin=${await unlockToken(env.FINUX_VAULT, sessionHash, user.id, expires)}; Path=/api/admin/; HttpOnly; SameSite=Strict; Max-Age=${UNLOCK_MS / 1000}${secure ? "; Secure" : ""}` });
  }
  if (req.method === "POST" && path === "/api/admin/source/lock") {
    return json(200, { ok: true }, { "set-cookie": `fz_admin=; Path=/api/admin/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}` });
  }

  let cfg: ReturnType<typeof sourceConfig>;
  try { cfg = sourceConfig(env); } catch (e) { return err(500, (e as Error).message); }
  if (!cfg.token) return json(200, { configured: false, repo: cfg.repo, branch: cfg.branch, unlockedUntil: unlocked });
  const gh = new GitHub(cfg.repo, cfg.token, deps.fetchImpl ?? fetch);
  try {
    if (req.method === "GET" && path === "/api/admin/source/status") {
      return json(200, { configured: true, unlockedUntil: unlocked, ...(await sourceStatus(gh, cfg.repo, cfg.branch)) });
    }
    if (req.method === "GET" && path === "/api/admin/source/tree") {
      return json(200, await sourceTree(gh, cfg.branch));
    }
    if (req.method === "GET" && path === "/api/admin/source/file") {
      const p = url.searchParams.get("path") ?? "";
      if (!/^[A-Za-z0-9._\-\/]{1,300}$/.test(p) || p.split("/").includes("..")) return err(400, "Bad path.");
      return json(200, await sourceFile(gh, p, cfg.branch));
    }
    // ----- writes: need the admin unlock -----
    if (req.method === "POST" && path.startsWith("/api/admin/source/")) {
      if (!unlocked) return err(403, "Unlock with your sound key first.", { code: "locked" });
      if (path === "/api/admin/source/propose") {
        const b = await body<{ title: string; changes: unknown }>(req, 2_000_000);
        const title = str(b.title, 120).replace(/[\r\n]/g, " ");
        if (!title) return err(400, "Say what the change does.");
        const changes = checkChanges(b.changes);
        const pr = await propose(gh, cfg.branch, changes, title, user.id, now);
        await audit(db, user.id, "source.propose", `#${pr.number}`, { files: changes.map((c) => c.path), title }, now);
        return json(200, pr);
      }
      if (path === "/api/admin/source/merge") {
        const b = await body<{ number: number; headSha: string }>(req);
        const n = Number(b.number);
        const sha = str(b.headSha, 40);
        if (!Number.isInteger(n) || n < 1 || !/^[0-9a-f]{40}$/.test(sha)) return err(400, "Bad pull request.");
        const m = await merge(gh, cfg.repo, cfg.branch, n, sha);
        await audit(db, user.id, "source.merge", `#${n}`, { sha: m.sha }, now);
        return json(200, m);
      }
      if (path === "/api/admin/source/close") {
        const n = Number((await body<{ number: number }>(req)).number);
        if (!Number.isInteger(n) || n < 1) return err(400, "Bad pull request.");
        const r = await closePull(gh, cfg.repo, n);
        await audit(db, user.id, "source.close", `#${n}`, null, now);
        return json(200, r);
      }
    }
  } catch (e) {
    if (e instanceof SourceError) return err(e.status, e.message);
    return err(502, "GitHub is unavailable. Check the repository connection before retrying.", { code: "source_unavailable" });
  }
  return err(404, "Unknown route.");
}

// ---------- files ----------
async function serveFile(req: Request, env: Env, db: D1Like, id: number, now: number): Promise<Response> {
  const user = await currentUser(req, db, now);
  if (!user || !(await siteAccess(db, env, user.id))) return new Response("Sign in first.", { status: 401, headers: SECURITY_HEADERS });
  const a = await db.prepare(`SELECT owner, room, name, mime, kind, data FROM attachments WHERE id=?`).bind(id)
    .first<{ owner: string; room: string; name: string; mime: string; kind: string; data: string }>();
  const allowed = a && (!isTeam(a.room) ? a.owner === user.id : (await roomAccess(db, user.id, a.room)) !== "none");
  if (!a || !allowed) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
  const headers = {
    ...SECURITY_HEADERS,
    "cache-control": "private, no-store",
    "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(a.name)}`,
  };
  if (a.kind === "image") {
    const bytes = Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0));
    return new Response(bytes, { headers: { ...headers, "content-type": a.mime } });
  }
  return new Response(a.data, { headers: { ...headers, "content-type": "text/plain; charset=utf-8" } });
}

/** github.com/o/r/blob/ref/path or raw.githubusercontent.com/o/r/ref/path → raw URL; anything else → null. */
export function githubRawUrl(input: string): string | null {
  let u: URL;
  try { u = new URL(input.startsWith("http") ? input : `https://${input}`); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const seg = u.pathname.split("/").filter(Boolean);
  const okPart = (x: string | undefined) => !!x && /^[A-Za-z0-9._-]{1,100}$/.test(x) && x !== "." && x !== "..";
  const okPath = (xs: string[]) => xs.length > 0 && xs.every((x) => /^[A-Za-z0-9._@+%-]{1,200}$/.test(x) && x !== "." && x !== "..");
  if (u.hostname === "github.com" && seg[2] === "blob" && okPart(seg[0]) && okPart(seg[1]) && okPart(seg[3]) && okPath(seg.slice(4))) {
    return `https://raw.githubusercontent.com/${seg[0]}/${seg[1]}/${seg[3]}/${seg.slice(4).join("/")}`;
  }
  if (u.hostname === "raw.githubusercontent.com" && okPart(seg[0]) && okPart(seg[1]) && okPart(seg[2]) && okPath(seg.slice(3))) {
    return `https://raw.githubusercontent.com/${seg.slice(0, 3).join("/")}/${seg.slice(3).join("/")}`;
  }
  return null;
}

// ---------- Cookie: the personal assistant ----------
const cookieModels = new Map<string, { model: string; at: number }>();
async function cookieModel(p: ProviderId, key: string, deps: Deps, now: number): Promise<string | null> {
  const k = `${p}:${await sha256Hex(key)}`;
  const hit = cookieModels.get(k);
  if (hit && now - hit.at < 3_600_000) return hit.model;
  const model = await autoModel(p, key, deps);
  if (model) cookieModels.set(k, { model, at: now });
  return model;
}
async function cookieItems(db: D1Like, owner: string, now: number): Promise<CookieItem[]> {
  const r = await db.prepare(`SELECT id, kind, body, due, done, created FROM cookie_items WHERE owner=? AND (done=0 OR created>=?)
    ORDER BY done, CASE WHEN due IS NULL THEN 1 ELSE 0 END, due, id DESC LIMIT ?`).bind(owner, now - 7 * 86_400_000, MAX_ITEMS).all<CookieItem>();
  return r.results;
}
async function addCookieItem(db: D1Like, owner: string, kind: CookieKind, body: string, due: number | null, now: number): Promise<CookieItem | string> {
  const n = await db.prepare(`SELECT COUNT(*) AS n FROM cookie_items WHERE owner=?`).bind(owner).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_ITEMS) return `Cookie keeps up to ${MAX_ITEMS} items. Delete some finished ones first.`;
  const row = await db.prepare(`INSERT INTO cookie_items (owner, kind, body, due, done, created) VALUES (?, ?, ?, ?, 0, ?) RETURNING id, kind, body, due, done, created`)
    .bind(owner, kind, body, kind === "reminder" ? due : due ?? null, now).first<CookieItem>();
  return row!;
}

async function handleCookie(req: Request, env: Env, db: D1Like, user: User, url: URL, deps: Deps, now: number): Promise<Response> {
  const path = url.pathname;
  if (req.method === "GET" && path === "/api/cookie/items") return json(200, { items: await cookieItems(db, user.id, now) });
  if (req.method === "POST" && path === "/api/cookie/items") {
    const b = await body<any>(req);
    const kind = COOKIE_KINDS.find((k) => k === b.kind);
    const text = cleanBody(b.body);
    const due = cleanDue(b.due);
    if (!kind) return err(400, "Pick reminder, to-do or note.");
    if (!text) return err(400, "Write what to save.");
    if (due === undefined) return err(400, "That time doesn't look right.");
    if (kind === "reminder" && !due) return err(400, "Give the reminder a time.");
    const item = await addCookieItem(db, user.id, kind, text, due, now);
    return typeof item === "string" ? err(400, item) : json(200, { item });
  }
  const one = path.match(/^\/api\/cookie\/items\/(\d{1,12})$/);
  if (one && (req.method === "PATCH" || req.method === "DELETE")) {
    const id = Number(one[1]);
    const cur = await db.prepare(`SELECT id, kind, body, due, done, created FROM cookie_items WHERE id=? AND owner=?`).bind(id, user.id).first<CookieItem>();
    if (!cur) return err(404, "That item is gone.");
    if (req.method === "DELETE") {
      await db.prepare(`DELETE FROM cookie_items WHERE id=? AND owner=?`).bind(id, user.id).run();
      return json(200, { ok: true });
    }
    const b = await body<any>(req);
    const text = b.body === undefined ? cur.body : cleanBody(b.body);
    const due = b.due === undefined ? cur.due : cleanDue(b.due);
    const done = b.done === undefined ? cur.done : b.done ? 1 : 0;
    if (!text) return err(400, "Write what to save.");
    if (due === undefined) return err(400, "That time doesn't look right.");
    if (cur.kind === "reminder" && !due) return err(400, "Give the reminder a time.");
    const item = await db.prepare(`UPDATE cookie_items SET body=?, due=?, done=? WHERE id=? AND owner=? RETURNING id, kind, body, due, done, created`)
      .bind(text, due, done, id, user.id).first<CookieItem>();
    return json(200, { item });
  }
  if (req.method === "POST" && path === "/api/cookie/ask") {
    const b = await body<any>(req);
    const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
    const requestId = str(b.requestId, 40);
    if (!prompt || prompt.length > MAX_PROMPT) return err(400, `Write a question up to ${MAX_PROMPT.toLocaleString()} characters.`);
    if (!UUID_RE.test(requestId)) return err(400, "Missing request ID. Refresh the page.");
    const zone = cleanZone(b.zone);
    // FrostWAIV-style pick: the first AI you have a key for, Gemini first. The same AI answers a retry.
    const isOwner = ownerIds(env).has(user.id);
    const want = typeof b.ai === "string" && (COOKIE_ORDER as readonly string[]).includes(b.ai) ? [b.ai as ProviderId] : [...COOKIE_ORDER] as ProviderId[];
    let pick: ProviderPick | null = null;
    for (const p of want) {
      const key = (await userKey(db, env, user.id, p)) ?? (isOwner ? ((env[ENV_KEY[p]] as string | undefined) ?? null) : null);
      if (!key) continue;
      try { const model = await cookieModel(p, key, deps, now); if (model) { pick = { id: p, model }; break; } } catch { /* try the next AI */ }
    }
    if (!pick) return err(400, "Connect an AI in Virgo first (Settings, then Connect your AIs). Cookie uses the same keys.", { code: "no_keys" });
    const items = await cookieItems(db, user.id, now);
    const system = cookiePrompt({ name: user.name || "you", now, zone, items });
    const r = await handleAsk(new Request("https://internal/api/ask", { method: "POST", body: JSON.stringify({ room: "cookie", prompt, requestId, providers: [pick], crossReview: false, retry: !!b.retry }) }),
      env, db, user, deps, now, { system });
    const j: any = await r.json();
    if (!r.ok) return json(r.status, j);
    // Save what the person asked Cookie to save. Only their own list is touched.
    const saved: CookieItem[] = [];
    const finished: number[] = [];
    const answer = (j.results ?? []).find((x: any) => x.ok);
    if (answer && !b.retry) {
      for (const a of parseActions(String(answer.text ?? ""))) {
        if (a.type === "done") {
          const u = await db.prepare(`UPDATE cookie_items SET done=1 WHERE id=? AND owner=? AND done=0`).bind(a.id, user.id).run();
          if ((u as any).meta?.changes ?? 1) finished.push(a.id);
          continue;
        }
        const item = await addCookieItem(db, user.id, a.type === "remind" ? "reminder" : a.type, a.body, a.type === "remind" ? a.due : null, now);
        if (typeof item !== "string") saved.push(item);
      }
    }
    return json(200, { ...j, saved, finished });
  }
  return err(404, "Not found.");
}

function cardPage(u: { name: string; created: number } | null, valid: boolean): string {
  const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const since = u ? new Date(u.created).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "";
  const body = !u ? "<h1>No such card</h1><p>This card number isn't one wav.finux.tech issued.</p>"
    : valid ? `<h1 class="ok">Valid member card</h1><p class="name">${esc(u.name)}</p><p>Member since ${since}</p>`
    : `<h1 class="bad">Not a current member</h1><p class="name">${esc(u.name)}</p><p>This card is no longer valid.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Member card check · wav.finux.tech</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;text-align:center}main{padding:32px;max-width:420px}
.band{background:#000;color:#fff;font-weight:900;font-size:40px;letter-spacing:2px;padding:6px 20px;border-radius:12px}.ok{color:#7ef0a4}.bad{color:#ff8a8a}.name{font-size:24px;font-weight:700}small{color:#999}</style>
</head><body><main><div class="band">PRESS</div>${body}<small>Issued by wav.finux.tech, an independent media outlet. Checked just now.</small></main></body></html>`;
}

// ---------- FrostQore node view (explorer JSON, read-only) ----------
let chainCache: { at: number; body: unknown } | null = null;
async function chainView(env: Env, deps: Deps, now: number): Promise<unknown> {
  if (chainCache && now - chainCache.at < 15_000) return chainCache.body;
  const src = typeof env.CHAIN_URL === "string" && /^https:\/\/[^\s]+$/.test(env.CHAIN_URL) ? env.CHAIN_URL : "https://see.finux.tech/api/chain";
  let body: unknown;
  try {
    const r = await (deps.fetchImpl ?? fetch)(src, { redirect: "manual", signal: AbortSignal.timeout(8_000), headers: { accept: "application/json" } });
    const text = r.ok ? await r.text() : "";
    const j = text && text.length < 2_000_000 ? JSON.parse(text) : null;
    const hex = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{64}$/.test(v) ? v : "");
    const amt = (v: unknown) => (typeof v === "string" && /^[0-9.]{1,32}$/.test(v) ? v : "");
    if (!j || !Array.isArray(j.blocks)) throw new Error("bad");
    body = {
      ok: true,
      network: typeof j.network === "string" ? j.network.replace(/[^\w-]/g, "").slice(0, 24) : "",
      height: Number.isSafeInteger(j.height) ? j.height : 0,
      issued: amt(j.issued),
      tip: hex(j.tip),
      verified: j.verified === true,
      blocks: j.blocks.slice(-30).reverse().map((b: any) => ({
        height: Number.isSafeInteger(b?.height) ? b.height : 0,
        id: hex(b?.id),
        time: Number.isSafeInteger(b?.time) ? b.time : 0,
        miner: hex(b?.miner),
        payout: amt(b?.payout),
      })),
    };
  } catch {
    body = { ok: false, message: "The QoreChain explorer isn't answering right now. Try again in a minute." };
  }
  chainCache = { at: now, body };
  return body;
}
