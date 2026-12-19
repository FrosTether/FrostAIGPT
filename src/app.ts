// FrozenGPT (Finux Build Pro) request handling.
// Sign-in is by fOTR sound key: the browser signs a one-time server challenge
// with the key unlocked from the user's WAV + passphrase. The server keeps
// public keys only. Everything after sign-in runs through the freemium
// modules in ../lib in the order the handoff requires:
//   siteAccess → roomAccess → resolvePlan → checkAsk → open → chooseKey → claim → ask → save → settle

import { PLANS, resolvePlan, checkAsk, checkFeature, ownerIds, type Plan, type ProviderId, type Subscription } from "../lib/plans.ts";
import { chooseKey, claim, settle, priceOf, costCents, monthStart, ENV_KEY, type D1Like } from "../lib/billing.ts";
import { ADAPTERS, ask, listModels, type Turn } from "../lib/providers.ts";
import { seal, open } from "../lib/vault.ts";
import { siteAccess, roomAccess, redeemInvite, sha256Hex } from "../lib/access.ts";
import { handleBilling, enabledProcessors, type PayEnv } from "../lib/payments.ts";
import { verify, challengeMessage, userIdFromSpki, unb64, b64 } from "../lib/fotr.ts";

export interface Env extends PayEnv {
  DB: D1Like;
  FINUX_VAULT?: string;
  OWNER_USER_IDS?: string;
  MODEL_PRICES?: string;
  OPENAI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  XAI_API_KEY?: string;
  GEMINI_API_KEY?: string;
  [k: string]: unknown;
}

export interface Assets { html: string; js: string; css: string }
export interface Deps { fetchImpl?: typeof fetch; now?: () => number }

const PROVIDERS: ProviderId[] = ["openai", "anthropic", "xai", "gemini"];
const SESSION_DAYS = 30;
const CHALLENGE_MS = 120_000;
const MAX_PENDING = 200;
const MAX_PROMPT = 20_000;
const MAX_OUTPUT_TOKENS = 2_000;
const HISTORY_POSTS = 60;
const MODEL_RE = /^[A-Za-z0-9._:\/-]{1,100}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYSTEM_PROMPT =
  "You are one of several AI engineers working together in FrozenGPT, a shared engineering workspace by Finux. " +
  "Answer the latest question directly and concretely. Answers from other models may appear in the conversation, labelled in brackets. " +
  "Never claim to have run code, commands or deployments yourself.";

// ---------- helpers ----------
const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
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
async function body<T>(req: Request): Promise<Partial<T>> {
  try {
    const t = await req.text();
    if (t.length > 200_000) return {};
    const v = JSON.parse(t);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
function cookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}
async function audit(db: D1Like, actor: string, action: string, target: string | null, detail: unknown, now: number) {
  await db.prepare(`INSERT INTO audit_events (actor, action, target, detail, created) VALUES (?, ?, ?, ?, ?)`)
    .bind(actor, action, target, detail == null ? null : JSON.stringify(detail), now).run();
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
    `SELECT COUNT(DISTINCT replace(request_id, ':review', '')) AS n FROM usage_ledger WHERE user_id=? AND created>=?`,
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

async function userKey(db: D1Like, env: Env, userId: string, provider: ProviderId): Promise<string | null> {
  const row = await db.prepare(`SELECT sealed FROM provider_keys WHERE owner=? AND service=?`).bind(userId, provider).first<{ sealed: string }>();
  if (!row || !env.FINUX_VAULT) return null;
  try {
    return await open(env.FINUX_VAULT, userId, provider, row.sealed);
  } catch {
    return null;
  }
}

/** Private rooms are stored as room "private" and always scoped by owner. Team rooms are "team:<id>". */
function normRoom(v: unknown): string | null {
  const r = typeof v === "string" ? v : "private";
  if (r === "private") return r;
  return /^team:[0-9a-f]{16}$/.test(r) ? r : null;
}

async function roomPosts(db: D1Like, userId: string, room: string, plan: Plan, now: number, limit: number) {
  const since = plan.historyDays == null ? 0 : now - plan.historyDays * 86_400_000;
  const q = room === "private"
    ? db.prepare(`SELECT id, owner, room, author, body, sent, request_id, kind, provider, model FROM posts
                  WHERE owner=? AND room='private' AND sent>=? ORDER BY id DESC LIMIT ?`).bind(userId, since, limit)
    : db.prepare(`SELECT id, owner, room, author, body, sent, request_id, kind, provider, model FROM posts
                  WHERE room=? AND sent>=? ORDER BY id DESC LIMIT ?`).bind(room, since, limit);
  const r = await q.all<{ id: number; owner: string; room: string; author: string; body: string; sent: number; request_id: string | null; kind: string | null; provider: string | null; model: string | null }>();
  return r.results.reverse();
}

// ---------- the ask pipeline ----------
interface ProviderPick { id: ProviderId; model: string }
type ProviderOutcome =
  | { provider: ProviderId; model: string; ok: true; postId: number; text: string; sponsored: boolean; costCents: number; repeated?: boolean }
  | { provider: ProviderId; model: string; ok: false; code: string; message: string };

async function runProvider(args: {
  db: D1Like; env: Env; plan: Plan; user: User; room: string; requestId: string; kind: "answer" | "review";
  pick: ProviderPick; history: Turn[]; promptChars: number; deps: Deps; now: number; retryFailed?: boolean;
}): Promise<ProviderOutcome> {
  const { db, env, plan, user, room, requestId, kind, pick, deps, now } = args;
  const base = { provider: pick.id, model: pick.model };
  const label = ADAPTERS[pick.id].label;
  // open → chooseKey
  const own = await userKey(db, env, user.id, pick.id);
  const choice = await chooseKey({
    db, env: env as Record<string, string | undefined>, plan, userId: user.id, provider: pick.id, model: pick.model,
    userKey: own, promptChars: args.promptChars, maxOutputTokens: MAX_OUTPUT_TOKENS, now,
  });
  if (!choice.ok) return { ...base, ok: false, code: choice.code, message: choice.message };
  // claim (idempotent per user+request+provider; budget re-checked atomically)
  const claimArgs = {
    userId: user.id, requestId, provider: pick.id, model: pick.model, sponsored: choice.sponsored,
    reserveCents: choice.reserveCents, budgetCents: plan.sponsoredCentsPerMonth, now,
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
    const r = await ask(pick.id, choice.key, { model: pick.model, system: SYSTEM_PROMPT, history: args.history, maxOutputTokens: MAX_OUTPUT_TOKENS },
      { fetchImpl: deps.fetchImpl, timeoutMs: 90_000 });
    const text = r.text.trim() || "(empty answer)";
    await db.prepare(
      `INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind, provider, model) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(user.id, room, label, text, now, requestId, kind, pick.id, r.model).run();
    const saved = await db.prepare(`SELECT id FROM posts WHERE owner=? AND room=? AND request_id=? AND kind=? AND author=?`)
      .bind(user.id, room, requestId, kind, label).first<{ id: number }>();
    const price = priceOf(env as Record<string, string | undefined>, pick.id, pick.model);
    const cost = choice.sponsored && price
      ? costCents(price, r.inputTokens ?? Math.ceil(args.promptChars / 3), r.outputTokens ?? MAX_OUTPUT_TOKENS)
      : 0;
    await settle(db, { userId: user.id, requestId, provider: pick.id }, { ok: true, costCents: cost, postId: saved!.id });
    return { ...base, ok: true, postId: saved!.id, text, sponsored: choice.sponsored, costCents: cost };
  } catch (e: any) {
    await settle(db, { userId: user.id, requestId, provider: pick.id }, { ok: false });
    return { ...base, ok: false, code: "provider_error", message: String(e?.message ?? `${label} failed`).slice(0, 300) };
  }
}

function toTurns(posts: Awaited<ReturnType<typeof roomPosts>>, names: Map<string, string>): Turn[] {
  return posts.map((p) =>
    p.kind === "question"
      ? { role: "user" as const, text: p.body, author: names.get(p.owner) ?? "user" }
      : { role: "assistant" as const, text: p.body, author: p.kind === "review" ? `${p.author} review` : p.author },
  );
}

async function handleAsk(req: Request, env: Env, db: D1Like, user: User, deps: Deps, now: number): Promise<Response> {
  const b = await body<{ room: string; prompt: string; requestId: string; providers: ProviderPick[]; crossReview: boolean; retry: boolean }>(req);
  const room = normRoom(b.room);
  const prompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
  const requestId = str(b.requestId, 40);
  if (!room) return err(400, "Unknown room.");
  if (!prompt || prompt.length > MAX_PROMPT) return err(400, `Write a question up to ${MAX_PROMPT.toLocaleString()} characters.`);
  if (!UUID_RE.test(requestId)) return err(400, "Missing request ID. Refresh the page.");
  const picks: ProviderPick[] = [];
  for (const p of Array.isArray(b.providers) ? b.providers : []) {
    if (!p || !PROVIDERS.includes(p.id as ProviderId) || typeof p.model !== "string" || !MODEL_RE.test(p.model)) return err(400, "Unknown model.");
    if (picks.some((x) => x.id === p.id)) return err(400, "Pick each provider once.");
    picks.push({ id: p.id as ProviderId, model: p.model });
  }

  // roomAccess
  const access = await roomAccess(db, user.id, room);
  if (access !== "write" && access !== "admin") return err(403, "You can't post in this room.");
  // resolvePlan → checkAsk
  const plan = await loadPlan(db, env, user.id, now);
  const already = await db.prepare(`SELECT 1 AS x FROM usage_ledger WHERE user_id=? AND request_id=? LIMIT 1`).bind(user.id, requestId).first();
  const gate = checkAsk(plan, picks.map((p) => p.id), {
    crossReview: !!b.crossReview,
    asksInLastHour: already ? 0 : await asksLastHour(db, user.id, now), // a retry of the same question isn't a new ask
  });
  if (!gate.ok) return err(gate.code === "upgrade_required" ? 402 : 429, gate.message, { code: gate.code });

  // Save the question once per request ID.
  await db.prepare(
    `INSERT OR IGNORE INTO posts (owner, repo, room, author, body, sent, request_id, kind) VALUES (?, NULL, ?, ?, ?, ?, ?, 'question')`,
  ).bind(user.id, room, user.name, prompt, now, requestId).run();

  const posts = await roomPosts(db, user.id, room, plan, now, HISTORY_POSTS);
  const names = await nameMap(db, posts.map((p) => p.owner));
  const history = toTurns(posts.filter((p) => !(p.request_id === requestId && p.kind !== "question")), names);
  const promptChars = history.reduce((n, t) => n + t.text.length, SYSTEM_PROMPT.length);

  const settled = await Promise.allSettled(picks.map((pick) =>
    runProvider({ db, env, plan, user, room, requestId, kind: "answer", pick, history, promptChars, deps, now, retryFailed: !!b.retry })));
  const results: ProviderOutcome[] = settled.map((s, i) =>
    s.status === "fulfilled" ? s.value : { provider: picks[i].id, model: picks[i].model, ok: false, code: "internal", message: "Something went wrong with this model." });

  // Cross-review (Pro/Owner): each model that answered reviews the others' answers.
  let reviews: ProviderOutcome[] = [];
  const answered = results.filter((r): r is Extract<ProviderOutcome, { ok: true }> => r.ok);
  if (b.crossReview && answered.length >= 2) {
    const reviewPrompt = "Review the other models' answers above to the latest question. Point out mistakes, risks and anything missing, then give your corrected final answer briefly.";
    const reviewHistory: Turn[] = [
      ...history,
      ...answered.map((a) => ({ role: "assistant" as const, text: a.text, author: ADAPTERS[a.provider].label })),
      { role: "user" as const, text: reviewPrompt, author: user.name },
    ];
    const chars = reviewHistory.reduce((n, t) => n + t.text.length, SYSTEM_PROMPT.length);
    const rs = await Promise.allSettled(answered.map((a) =>
      runProvider({ db, env, plan, user, room, requestId: `${requestId}:review`, kind: "review", pick: { id: a.provider, model: a.model }, history: reviewHistory, promptChars: chars, deps, now })));
    reviews = rs.map((s, i) =>
      s.status === "fulfilled" ? s.value : { provider: answered[i].provider, model: answered[i].model, ok: false, code: "internal", message: "Review failed." });
  }
  return json(200, { requestId, results, reviews });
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

export async function handle(req: Request, rawEnv: Env, assets: Assets, deps: Deps = {}): Promise<Response> {
  const env = stripeOnly(rawEnv);
  const url = new URL(req.url);
  const path = url.pathname;
  const now = (deps.now ?? Date.now)();
  const db = env.DB;
  const secure = url.protocol === "https:";

  // Static app
  if (req.method === "GET" && (path === "/" || path === "/index.html")) {
    return new Response(assets.html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ...SECURITY_HEADERS,
      },
    });
  }
  if (req.method === "GET" && path === "/app.js") return new Response(assets.js, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  if (req.method === "GET" && path === "/app.css") return new Response(assets.css, { headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS } });
  if (req.method === "GET" && path === "/health") return json(200, { ok: true });
  if (!path.startsWith("/api/")) return new Response("Not found", { status: 404 });

  // Payment webhooks authenticate by signature, not by session or header.
  if (path.startsWith("/api/billing/webhook/")) return handleBilling(req, env, db, null, deps.fetchImpl ?? fetch);

  // Every other API call must come from our own page.
  if (req.headers.get("x-finux") !== "build") return err(403, "Forbidden.");

  try {
    // ----- fOTR sign-in -----
    if (req.method === "POST" && path === "/api/auth/challenge") {
      const { purpose } = await body<{ purpose: string }>(req);
      if (purpose !== "register" && purpose !== "login") return err(400, "Bad purpose.");
      await db.prepare(`DELETE FROM auth_challenges WHERE expires<?`).bind(now).run();
      const id = randHex(16), nonce = randHex(32);
      await db.prepare(`INSERT INTO auth_challenges (id, nonce, purpose, expires, used) VALUES (?, ?, ?, ?, NULL)`)
        .bind(id, nonce, purpose, now + CHALLENGE_MS).run();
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
        keys: keys.results.map((k) => k.service),
        serverKeys: isOwner ? PROVIDERS.filter((p) => !!env[ENV_KEY[p]]) : [],
        processors: enabledProcessors(env),
        plans: { free: PLANS.free, pro: PLANS.pro },
      });
    }

    // Redeeming an invite works for a signed-in user who is still waiting for access.
    if (req.method === "POST" && path === "/api/invites/redeem") {
      const { token } = await body<{ token: string }>(req);
      if (!(await redeemInvite(db, user.id, str(token, 200), now))) return err(400, "That invite is used, expired or wrong.");
      await db.prepare(`UPDATE users SET status='active' WHERE id=?`).bind(user.id).run();
      return json(200, { ok: true });
    }

    // Billing options/checkout/portal for any signed-in user.
    if (path.startsWith("/api/billing/")) return handleBilling(req, env, db, user.id, deps.fetchImpl ?? fetch);

    // siteAccess: everything below needs an active membership.
    if (!(await siteAccess(db, env, user.id))) return err(403, "Your access request is waiting for the owner's approval.", { code: "pending" });

    if (req.method === "POST" && path === "/api/ask") return handleAsk(req, env, db, user, deps, now);

    if (req.method === "GET" && path === "/api/posts") {
      const room = normRoom(url.searchParams.get("room") ?? "private");
      if (!room) return err(400, "Unknown room.");
      if ((await roomAccess(db, user.id, room)) === "none") return err(403, "You don't have access to this room.");
      const plan = await loadPlan(db, env, user.id, now);
      const posts = await roomPosts(db, user.id, room, plan, now, 200);
      const names = await nameMap(db, posts.map((p) => p.owner));
      return json(200, { posts: posts.map((p) => ({ ...p, ownerName: names.get(p.owner) ?? null })) });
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
      return json(200, { keys: keys.results.map((k) => k.service) });
    }
    const keyMatch = path.match(/^\/api\/keys\/(openai|anthropic|xai|gemini)$/);
    if (keyMatch && req.method === "PUT") {
      const provider = keyMatch[1] as ProviderId;
      if (!env.FINUX_VAULT) return err(503, "Key storage isn't set up on this server yet.");
      const { key } = await body<{ key: string }>(req);
      const k = str(key, 400);
      if (k.length < 10) return err(400, "Paste the full API key.");
      let models: string[];
      try {
        models = await listModels(provider, k, { fetchImpl: deps.fetchImpl, timeoutMs: 20_000 });
      } catch (e: any) {
        return err(400, `${ADAPTERS[provider].label} didn't accept that key. ${String(e?.message ?? "").slice(0, 200)}`);
      }
      await db.prepare(`INSERT INTO provider_keys (owner, service, sealed) VALUES (?, ?, ?) ON CONFLICT(owner, service) DO UPDATE SET sealed=excluded.sealed`)
        .bind(user.id, provider, await seal(env.FINUX_VAULT, user.id, provider, k)).run();
      await audit(db, user.id, "key.replace", provider, null, now);
      return json(200, { ok: true, models: models.slice(0, 300) });
    }
    if (keyMatch && req.method === "DELETE") {
      await db.prepare(`DELETE FROM provider_keys WHERE owner=? AND service=?`).bind(user.id, keyMatch[1]).run();
      await audit(db, user.id, "key.delete", keyMatch[1], null, now);
      return json(200, { ok: true });
    }
    const modelsMatch = path.match(/^\/api\/models\/(openai|anthropic|xai|gemini)$/);
    if (modelsMatch && req.method === "GET") {
      const provider = modelsMatch[1] as ProviderId;
      const key = (await userKey(db, env, user.id, provider)) ?? (isOwner ? (env[ENV_KEY[provider]] as string | undefined) ?? null : null);
      if (!key) return err(400, `Add your ${ADAPTERS[provider].label} key in Settings to load its models.`, { code: "no_key" });
      try {
        const models = await listModels(provider, key, { fetchImpl: deps.fetchImpl, timeoutMs: 20_000 });
        return json(200, { models: models.slice(0, 300) });
      } catch (e: any) {
        return err(502, String(e?.message ?? "Couldn't load models").slice(0, 200));
      }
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
      const b = await body<{ roomId: string; role: string; days: number; email: string }>(req);
      const roomId = b.roomId ? str(b.roomId, 16) : null;
      if (roomId) {
        if (!/^[0-9a-f]{16}$/.test(roomId) || (await roomAccess(db, user.id, `team:${roomId}`)) !== "admin") return err(403, "Only the room owner can invite people to it.");
      } else if (!isOwner) return err(403, "Only the site owner can send site invites.");
      const role = b.role === "viewer" ? "viewer" : "member";
      const days = Math.min(30, Math.max(1, Math.floor(Number(b.days) || 7)));
      const token = randHex(24);
      await db.prepare(`INSERT INTO invites (token_hash, email, room_id, role, created_by, expires, used_by, revoked) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`)
        .bind(await sha256Hex(token), str(b.email, 120) || null, roomId, role, user.id, now + days * 86_400_000).run();
      await audit(db, user.id, "invite.create", roomId ?? "site", { role, days }, now);
      return json(200, { token, expires: now + days * 86_400_000 });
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
        if (ownerIds(env).has(id)) return err(400, "That's an owner account.");
        if (path.endsWith("approve")) {
          await db.prepare(`INSERT INTO site_members (user_id, status, joined) VALUES (?, 'active', ?) ON CONFLICT(user_id) DO UPDATE SET status='active'`).bind(id, now).run();
          await db.prepare(`UPDATE users SET status='active' WHERE id=?`).bind(id).run();
        } else {
          await db.prepare(`UPDATE site_members SET status='revoked' WHERE user_id=?`).bind(id).run();
          await db.prepare(`DELETE FROM sessions WHERE user_id=?`).bind(id).run();
        }
        await audit(db, user.id, path.endsWith("approve") ? "member.approve" : "member.revoke", id, null, now);
        return json(200, { ok: true });
      }
      if (req.method === "GET" && path === "/api/admin/audit") {
        const r = await db.prepare(`SELECT actor, action, target, detail, created FROM audit_events ORDER BY id DESC LIMIT 100`).bind().all();
        return json(200, { events: r.results });
      }
    }
    return err(404, "Unknown route.");
  } catch (e: any) {
    console.error("request failed", path, e?.message);
    return err(500, "Server error. Try again.");
  }
}
