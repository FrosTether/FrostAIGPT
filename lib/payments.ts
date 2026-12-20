// Payment engine for Finux Build Pro.
// Two processors behind one interface:
//   - Stripe: cards, recurring monthly subscription, customer portal.
//   - BTCPay Server: self-hosted crypto, no middleman. Each settled invoice
//     adds 31 days of Pro (prepaid months, no auto-renew).
// Webhooks are signature-checked, applied once per event, and never move a
// subscription backwards because of an out-of-order delivery.
// The owner never pays and can't be downgraded by a webhook.

import type { D1Like } from "./billing.ts";
import { PLANS, ownerIds, resolvePlan, type PaidPlanId } from "./plans.ts";
import { qoinFindPayments, qoinInvoice, qoinMarkPaid, qoinPlans, type QoinEnv } from "./qoin.ts";

export type ProcessorId = "stripe" | "btcpay" | "qoin";

export interface PayEnv extends QoinEnv {
  OWNER_USER_IDS?: string;
  PUBLIC_URL?: string; // e.g. https://build.finux.tech
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_PRO?: string;
  /** No-code alternative to the API: a Stripe Payment Link (https://buy.stripe.com/...) for the Pro subscription. */
  STRIPE_PAYMENT_LINK?: string;
  STRIPE_PAYMENT_LINK_ID?: string; // plink_... from Stripe, distinct from the public URL
  /** Light plan ($4.99) Payment Link and its plink_ id. */
  STRIPE_LIGHT_LINK?: string;
  STRIPE_LIGHT_LINK_ID?: string;
  STRIPE_PRICE_LIGHT?: string;
  /** Stripe's no-code customer portal login link (https://billing.stripe.com/p/login/...). */
  STRIPE_PORTAL_LINK?: string;
  BTCPAY_URL?: string; // e.g. https://pay.finux.tech
  BTCPAY_STORE_ID?: string;
  BTCPAY_API_KEY?: string;
  BTCPAY_WEBHOOK_SECRET?: string;
}

/** What a verified webhook means for one user's subscription. */
export type PayEvent =
  | { kind: "ignore"; provider: ProcessorId; eventId: string; type: string }
  | { kind: "link"; provider: "stripe"; eventId: string; type: string; at: number; userId: string; externalRef: string; customerRef: string; plan: PaidPlanId }
  | {
      kind: "set";
      provider: ProcessorId;
      eventId: string;
      type: string;
      at: number; // event time, unix ms
      userId: string | null; // null: find the user by the subscription id (Payment Link subscriptions carry no metadata)
      status: "active" | "trialing" | "past_due" | "canceled";
      periodEnd: number;
      externalRef: string;
      customerRef: string;
      plan?: PaidPlanId | null; // Stripe only; null keeps the plan already known for this subscription
    }
  | { kind: "extend"; provider: ProcessorId; eventId: string; type: string; at: number; userId: string; days: number; externalRef: string; plan?: PaidPlanId };

type Fetch = typeof fetch;

// ---------- shared crypto ----------
async function hmacHex(secret: string, data: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ---------- Stripe ----------
export async function stripeVerify(rawBody: string, header: string | null, secret: string, now = Date.now(), toleranceSec = 300): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.split("=", 2) as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const sigs = parts.filter(([k, v]) => k === "v1" && /^[a-f0-9]{64}$/.test(v)).map(([, v]) => v);
  if (!Number.isFinite(t) || sigs.length === 0 || Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  return sigs.some((s) => safeEqual(s, expected));
}

function stripeStatus(s: string): "active" | "trialing" | "past_due" | "canceled" | null {
  if (s === "active" || s === "trialing" || s === "past_due") return s;
  if (s === "canceled" || s === "unpaid" || s === "incomplete_expired" || s === "paused") return "canceled";
  return null; // "incomplete": payment not done yet, grant nothing
}

const USER_ID_RE = /^fk_[0-9a-f]{40}$/;
function planForAmount(cents: unknown): PaidPlanId | null {
  return cents === PLANS.pro.priceCents ? "pro" : cents === PLANS.light.priceCents ? "light" : null;
}

/** Parse verified Stripe snapshots. A checkout links an account, never sets
 * an estimated billing period. Only a subscription supplies the entitlement. */
export function stripeEvent(evt: any, env?: PayEnv): PayEvent {
  const base = { provider: "stripe" as const, eventId: String(evt?.id ?? ""), type: String(evt?.type ?? "") };
  const ignore = { kind: "ignore" as const, ...base };
  const at = evt?.created * 1000;
  if (!base.eventId || !Number.isSafeInteger(at) || at <= 0) return ignore;
  const s = evt.data?.object ?? {};
  const id = (v: any) => typeof v === "string" ? v : v?.id;
  const customerRef = id(s.customer);
  if (typeof customerRef !== "string" || !customerRef) return ignore;
  const api = !!(env?.STRIPE_SECRET_KEY && env.STRIPE_PRICE_PRO);

  if (base.type === "checkout.session.completed" || base.type === "checkout.session.async_payment_succeeded") {
    const userId = s.client_reference_id;
    const externalRef = id(s.subscription);
    const link = id(s.payment_link);
    // Which plan this Payment Link sells. Without env (tests of parsing alone) the amount decides.
    const plan: PaidPlanId | null = env
      ? (link && link === env.STRIPE_PAYMENT_LINK_ID ? "pro" : link && link === env.STRIPE_LIGHT_LINK_ID ? "light" : null)
      : planForAmount(s.amount_subtotal);
    if (api || !plan || s.mode !== "subscription" || typeof userId !== "string" || !USER_ID_RE.test(userId) ||
        typeof externalRef !== "string" || !externalRef || s.payment_status !== "paid" ||
        s.currency !== "usd" || s.amount_subtotal !== PLANS[plan].priceCents ||
        !Number.isSafeInteger(s.amount_total) || s.amount_total < PLANS[plan].priceCents || !link) return ignore;
    return { kind: "link", ...base, at, userId, externalRef, customerRef, plan };
  }

  if (!["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
    "customer.subscription.paused", "customer.subscription.resumed"].includes(base.type) ||
    typeof s.id !== "string" || !s.id) return ignore;
  const status = base.type === "customer.subscription.deleted" ? "canceled" : stripeStatus(s.status);
  const items = s.items?.data ?? [];
  const item = api ? items.find((i: any) => id(i.price) === env!.STRIPE_PRICE_PRO || (env!.STRIPE_PRICE_LIGHT && id(i.price) === env!.STRIPE_PRICE_LIGHT)) : items[0];
  // Plan switches in the Stripe portal arrive here: the item's price tells Light from Pro.
  const plan: PaidPlanId | null = api && item
    ? (id(item.price) === env!.STRIPE_PRICE_PRO ? "pro" : "light")
    : planForAmount(item?.price?.unit_amount);
  const end = item?.current_period_end ?? s.current_period_end;
  if (!status || (status !== "canceled" && (!Number.isSafeInteger(end) || end <= 0))) return ignore;
  // Only API-created subscriptions with our configured price can establish
  // ownership via metadata. Payment Links always require a matching checkout.
  const userId = (!env || (api && item)) && typeof s.metadata?.user_id === "string" ? s.metadata.user_id : null;
  if (api && !item && (status === "active" || status === "trialing")) return ignore;
  return { kind: "set", ...base, at, userId, status, periodEnd: Number.isSafeInteger(end) ? end * 1000 : at, externalRef: s.id, customerRef, plan };
}

async function stripePost(env: PayEnv, path: string, form: Record<string, string>, f: Fetch): Promise<any> {
  const res = await f(`https://api.stripe.com/v1/${path}`, {
    method: "POST", redirect: "manual",
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const j: any = await res.json().catch(() => ({}));
  const host = path === "checkout/sessions" ? "checkout.stripe.com" : "billing.stripe.com";
  if (!res.ok || typeof j.url !== "string" || !j.url.startsWith(`https://${host}/`)) throw new Error("Stripe request failed");
  return j;
}

// ---------- BTCPay Server (Greenfield API) ----------
export async function btcpayVerify(rawBody: string, header: string | null, secret: string): Promise<boolean> {
  if (!header?.startsWith("sha256=") || !secret) return false;
  return safeEqual(header.slice(7), await hmacHex(secret, rawBody));
}

async function btcpayGet(env: PayEnv, path: string, f: Fetch): Promise<any> {
  const res = await f(`${env.BTCPAY_URL}/api/v1/stores/${env.BTCPAY_STORE_ID}/${path}`, {
    headers: { authorization: `token ${env.BTCPAY_API_KEY}` },
  });
  if (!res.ok) throw new Error(`BTCPay: HTTP ${res.status}`);
  return res.json();
}

/** The webhook only says "invoice X settled"; read the invoice itself before granting anything. */
export async function btcpayEvent(env: PayEnv, evt: any, f: Fetch = fetch): Promise<PayEvent> {
  const invoiceId = String(evt.invoiceId ?? "");
  const base = { provider: "btcpay" as const, eventId: `invoice:${invoiceId}`, type: String(evt.type) };
  if (evt.type !== "InvoiceSettled" || !invoiceId) return { kind: "ignore", ...base, eventId: String(evt.deliveryId ?? invoiceId) };
  if (evt.storeId && evt.storeId !== env.BTCPAY_STORE_ID) return { kind: "ignore", ...base };
  const inv = await btcpayGet(env, `invoices/${encodeURIComponent(invoiceId)}`, f);
  const userId = inv.metadata?.finuxUserId;
  if (inv.status !== "Settled" || inv.metadata?.finuxPlan !== "pro" || !userId) return { kind: "ignore", ...base };
  if (inv.currency !== "USD" || Number(inv.amount) * 100 < PLANS.pro.priceCents) return { kind: "ignore", ...base };
  return { kind: "extend", ...base, at: Number(evt.timestamp ?? 0) * 1000 || Date.now(), userId, days: 31, externalRef: invoiceId };
}

// ---------- apply ----------
// A single D1 transaction stores either half, reconciles any matching pair
// and records the event. A transient failure leaves the delivery retryable.
async function applyStripe(db: D1Like, ev: Extract<PayEvent, { kind: "link" | "set" }>, now: number) {
  const { externalRef: ref, customerRef: customer, userId, at, eventId } = ev;
  const unseen = "NOT EXISTS (SELECT 1 FROM payment_events WHERE provider='stripe' AND event_id=?)";
  const snapshot = ev.kind === "link"
    ? db.prepare(`INSERT INTO stripe_state (subscription_id, customer_id, user_id, linked_at, plan)
        SELECT ?, ?, ?, ?, ? WHERE ${unseen}
        ON CONFLICT(subscription_id) DO UPDATE SET user_id=excluded.user_id, linked_at=excluded.linked_at,
          plan=COALESCE(stripe_state.plan, excluded.plan)
        WHERE stripe_state.customer_id=excluded.customer_id AND stripe_state.user_id IS NULL`)
      .bind(ref, customer, userId, at, ev.plan, eventId)
    : db.prepare(`INSERT INTO stripe_state (subscription_id, customer_id, user_id, linked_at, status, period_end, event_at, plan)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${unseen}
        ON CONFLICT(subscription_id) DO UPDATE SET
          status=excluded.status, period_end=excluded.period_end, event_at=excluded.event_at,
          plan=COALESCE(excluded.plan, stripe_state.plan),
          user_id=COALESCE(stripe_state.user_id, excluded.user_id), linked_at=COALESCE(stripe_state.linked_at, excluded.linked_at)
        WHERE stripe_state.customer_id=excluded.customer_id
          AND (excluded.user_id IS NULL OR stripe_state.user_id IS NULL OR stripe_state.user_id=excluded.user_id)
          AND (stripe_state.event_at IS NULL OR excluded.event_at > stripe_state.event_at
            OR (excluded.event_at = stripe_state.event_at AND (excluded.status='canceled'
                OR (stripe_state.status!='canceled' AND (excluded.status='past_due'
                    OR (stripe_state.status!='past_due' AND excluded.period_end >= stripe_state.period_end))))))`)
      .bind(ref, customer, userId, userId ? at : null, ev.status, ev.periodEnd, at, ev.plan ?? null, eventId);
  // A late cancellation for an old subscription must not cancel its replacement.
  const apply = db.prepare(`INSERT INTO subscriptions
      (user_id, plan, status, current_period_end, provider, external_ref, customer_ref, last_event_at, updated)
      SELECT user_id, COALESCE(plan, 'pro'), status, period_end, 'stripe', subscription_id, customer_id, event_at, ?
      FROM stripe_state WHERE subscription_id=? AND customer_id=? AND user_id IS NOT NULL AND status IS NOT NULL
        AND (? IS NULL OR user_id=?) AND ${unseen}
      ON CONFLICT(user_id) DO UPDATE SET
        plan=excluded.plan, status=excluded.status, current_period_end=excluded.current_period_end, provider='stripe',
        external_ref=excluded.external_ref, customer_ref=excluded.customer_ref,
        last_event_at=excluded.last_event_at, updated=excluded.updated
      WHERE subscriptions.external_ref=excluded.external_ref
         OR (excluded.status IN ('active','trialing') AND
             (SELECT linked_at FROM stripe_state WHERE subscription_id=excluded.external_ref) >
             COALESCE((SELECT linked_at FROM stripe_state WHERE subscription_id=subscriptions.external_ref), 0))`)
    .bind(now, ref, customer, userId, userId, eventId);
  const record = db.prepare(`INSERT OR IGNORE INTO payment_events (provider, event_id, user_id, type, received)
      SELECT 'stripe', ?, user_id, ?, ? FROM stripe_state
      WHERE subscription_id=? AND customer_id=? AND user_id IS NOT NULL AND (? IS NULL OR user_id=?)`)
    .bind(eventId, ev.type, now, ref, customer, userId, userId);
  const [, projected, recorded] = await db.batch([snapshot, apply, record]);
  if (!recorded.meta.changes) {
    const known = await db.prepare("SELECT 1 FROM payment_events WHERE provider='stripe' AND event_id=?").bind(eventId).first();
    return known ? "duplicate" : "ignored";
  }
  return projected.meta.changes ? "applied" : "ignored";
}

export async function applyEvent(db: D1Like, env: PayEnv, ev: PayEvent, now = Date.now()): Promise<"applied" | "duplicate" | "ignored"> {
  if (ev.kind === "set" || ev.kind === "link") {
    if (ev.userId && ownerIds(env).has(ev.userId)) return "ignored";
    return applyStripe(db, ev, now);
  }
  const userId = ev.kind === "ignore" ? null : ev.userId;
  const first = await db
    .prepare(`INSERT OR IGNORE INTO payment_events (provider, event_id, user_id, type, received) VALUES (?, ?, ?, ?, ?)`)
    .bind(ev.provider, ev.eventId, userId, ev.type, now)
    .run();
  if (first.meta.changes === 0) return "duplicate";
  if (ev.kind === "ignore" || ownerIds(env).has(ev.userId!)) return "ignored";

  {
    // Prepaid: extend from whichever is later, now or the current paid-through date.
    const add = ev.days * 86_400_000;
    await db
      .prepare(
        `INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, external_ref, last_event_at, updated)
         VALUES (?, ?, 'active', ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           plan=excluded.plan, status='active', provider=excluded.provider, external_ref=excluded.external_ref,
           current_period_end=MAX(subscriptions.current_period_end, ?) + ?,
           last_event_at=MAX(subscriptions.last_event_at, excluded.last_event_at), updated=excluded.updated`,
      )
      .bind(ev.userId, ev.plan ?? "pro", now + add, ev.provider, ev.externalRef, ev.at, now, now, add)
      .run();
  }
  await db
    .prepare(`INSERT INTO audit_events (actor, action, target, detail, created) VALUES ('payments', 'plan.change', ?, ?, ?)`)
    .bind(ev.userId, JSON.stringify({ provider: ev.provider, event: ev.type, ref: ev.externalRef }), now)
    .run();
  return "applied";
}

// ---------- HTTP routes ----------
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The plan's Payment Link, if it's a real buy.stripe.com link with its plink_ id set. */
function paymentLink(env: PayEnv, plan: PaidPlanId = "pro"): string | null {
  const [url, linkId] = plan === "pro" ? [env.STRIPE_PAYMENT_LINK, env.STRIPE_PAYMENT_LINK_ID] : [env.STRIPE_LIGHT_LINK, env.STRIPE_LIGHT_LINK_ID];
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" && u.host === "buy.stripe.com" && !u.username && !u.password && /^plink_[A-Za-z0-9]+$/.test(linkId ?? "") ? u.toString() : null;
  } catch { return null; }
}

/** Paid plans someone can buy right now through Stripe. */
export function stripePlans(env: PayEnv): PaidPlanId[] {
  const api = !!(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_PRO);
  return (["light", "pro"] as const).filter((p) => api ? (p === "pro" || !!env.STRIPE_PRICE_LIGHT) : !!paymentLink(env, p));
}

export function enabledProcessors(env: PayEnv): ProcessorId[] {
  const out: ProcessorId[] = [];
  if (env.STRIPE_WEBHOOK_SECRET && stripePlans(env).length) out.push("stripe");
  if (env.BTCPAY_URL && env.BTCPAY_STORE_ID && env.BTCPAY_API_KEY && env.BTCPAY_WEBHOOK_SECRET) out.push("btcpay");
  if (qoinPlans(env).length) out.push("qoin");
  return out;
}

/**
 * Mount under /api/billing/*. `userId` is the signed-in user (null for webhooks,
 * which authenticate by signature instead). Browser routes still need the
 * existing X-Finux: build header check before this is called.
 */
export async function handleBilling(req: Request, env: PayEnv, db: D1Like, userId: string | null, f: Fetch = fetch): Promise<Response> {
  const path = new URL(req.url).pathname.slice("/api/billing".length);
  const procs = enabledProcessors(env);

  if (req.method === "POST" && path === "/webhook/stripe") {
    if (!procs.includes("stripe")) return reply(404, { error: "not enabled" });
    const raw = await req.text();
    if (!(await stripeVerify(raw, req.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET!))) return reply(400, { error: "bad signature" });
    let event;
    try { event = stripeEvent(JSON.parse(raw), env); }
    catch { return reply(400, { error: "bad event" }); }
    try { return reply(200, { result: await applyEvent(db, env, event) }); }
    catch { return reply(503, { error: "Please retry delivery." }); }
  }
  if (req.method === "POST" && path === "/webhook/btcpay") {
    if (!procs.includes("btcpay")) return reply(404, { error: "not enabled" });
    const raw = await req.text();
    if (!(await btcpayVerify(raw, req.headers.get("btcpay-sig"), env.BTCPAY_WEBHOOK_SECRET!))) return reply(400, { error: "bad signature" });
    try {
      return reply(200, { result: await applyEvent(db, env, await btcpayEvent(env, JSON.parse(raw), f)) });
    } catch {
      return reply(502, { error: "could not confirm invoice" }); // BTCPay retries failed deliveries
    }
  }

  if (!userId) return reply(401, { error: "sign in first" });
  if (req.method === "GET" && path === "/options") {
    return reply(200, { processors: procs, price: { pro: PLANS.pro.priceCents, light: PLANS.light.priceCents, currency: "USD" }, stripePlans: procs.includes("stripe") ? stripePlans(env) : [], qoinPlans: qoinPlans(env), owner: ownerIds(env).has(userId) });
  }
  if (ownerIds(env).has(userId)) return reply(400, { error: "The owner account doesn't need a plan." });
  const back = env.PUBLIC_URL ?? new URL(req.url).origin;

  if (req.method === "POST" && path === "/checkout") {
    const { processor, plan: wanted } = (await req.json().catch(() => ({}))) as { processor?: ProcessorId; plan?: string };
    if (!processor || !procs.includes(processor)) return reply(400, { error: "Payment method not available." });
    if (processor === "qoin") return reply(400, { error: "Qoin payments use the Qoin checkout." });
    const plan: PaidPlanId = wanted === "light" ? "light" : "pro";
    if (processor === "stripe" && !stripePlans(env).includes(plan)) return reply(400, { error: `${PLANS[plan].label} isn't for sale yet.` });
    if (processor === "btcpay" && plan !== "pro") return reply(400, { error: "Crypto payments are for Pro only." });
    const current = await db
      .prepare(`SELECT plan, status, current_period_end, provider, customer_ref FROM subscriptions WHERE user_id=?`)
      .bind(userId)
      .first<{ plan: string; status: string; current_period_end: number; provider: string; customer_ref: string | null }>();
    // A second checkout would start a second subscription and charge twice.
    if (current && ((current.provider === "stripe" && current.status !== "canceled") || resolvePlan(userId, env, { plan: current.plan, status: current.status, currentPeriodEnd: current.current_period_end } as any).id !== "free")) {
      return reply(409, { error: "You already have a subscription. Use Manage plan to check it or switch plans." });
    }
    try {
      if (processor === "stripe" && paymentLink(env, plan) && !(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_PRO)) {
        // No API key: send them to the Payment Link, tagged with their account so the webhook knows who paid.
        const u = new URL(paymentLink(env, plan)!);
        u.searchParams.set("client_reference_id", userId);
        return reply(200, { url: u.toString() });
      }
      if (processor === "stripe") {
        // Reuse the Stripe customer from an earlier subscription so their history and card stay in one place.
        const who: Record<string, string> = current?.provider === "stripe" && current.customer_ref ? { customer: current.customer_ref } : {};
        const s = await stripePost(env, "checkout/sessions", {
          ...who,
          mode: "subscription",
          "line_items[0][price]": plan === "light" ? env.STRIPE_PRICE_LIGHT! : env.STRIPE_PRICE_PRO!,
          "line_items[0][quantity]": "1",
          client_reference_id: userId,
          "subscription_data[metadata][user_id]": userId,
          success_url: `${back}/?billing=success`,
          cancel_url: `${back}/?billing=cancel`,
        }, f);
        return reply(200, { url: s.url });
      }
      const res = await f(`${env.BTCPAY_URL}/api/v1/stores/${env.BTCPAY_STORE_ID}/invoices`, {
        method: "POST",
        headers: { authorization: `token ${env.BTCPAY_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          amount: (PLANS.pro.priceCents / 100).toFixed(2),
          currency: "USD",
          metadata: { finuxUserId: userId, finuxPlan: "pro", itemDesc: "Finux Build Pro, 31 days" },
          checkout: { redirectURL: `${back}/?billing=success`, redirectAutomatically: true },
        }),
      });
      const inv: any = await res.json().catch(() => ({}));
      if (!res.ok || !inv.checkoutLink) throw new Error("BTCPay invoice failed");
      return reply(200, { url: inv.checkoutLink });
    } catch {
      return reply(502, { error: "Checkout is unavailable. Please try again." });
    }
  }

  if (req.method === "POST" && (path === "/qoin/invoice" || path === "/qoin/check")) {
    if (!procs.includes("qoin")) return reply(404, { error: "Qoin payments aren't open yet." });
    if (path === "/qoin/invoice") {
      const { plan: wanted } = (await req.json().catch(() => ({}))) as { plan?: string };
      const plan: PaidPlanId = wanted === "light" ? "light" : "pro";
      if (!qoinPlans(env).includes(plan)) return reply(400, { error: `${PLANS[plan].label} isn't for sale in Qoin yet.` });
      const current = await db
        .prepare(`SELECT plan, status, current_period_end, provider FROM subscriptions WHERE user_id=?`)
        .bind(userId)
        .first<{ plan: string; status: string; current_period_end: number; provider: string }>();
      // A Stripe subscription renews by itself; paying in Qoin as well would charge twice.
      if (current?.provider === "stripe" && current.status !== "canceled") {
        return reply(409, { error: "You already have a Stripe subscription. Use Manage plan to check it." });
      }
      // Qoin is prepaid time: more of the same plan adds 31 days, but don't mix plans mid-period.
      if (current && current.status === "active" && current.current_period_end > Date.now() && current.plan !== plan) {
        return reply(409, { error: `You're on ${PLANS[current.plan as PaidPlanId]?.label ?? current.plan} until ${new Date(current.current_period_end).toISOString().slice(0, 10)}.` });
      }
      try {
        const inv = await qoinInvoice(db, env, userId, plan);
        return reply(200, { invoice: inv.id, plan, amount: inv.amount, payTo: inv.payTo, expires: inv.expires });
      } catch {
        return reply(503, { error: "Qoin checkout is busy. Please try again." });
      }
    }
    try {
      const { matches, waiting } = await qoinFindPayments(db, env, userId, f);
      let applied = 0;
      for (const m of matches) {
        const r = await applyEvent(db, env, { kind: "extend", provider: "qoin", eventId: `block:${m.blockId}`, type: "QoinPayment", at: m.at, userId, days: 31, externalRef: m.invoiceId, plan: m.plan });
        if (r === "applied") applied++;
        if (r !== "ignored") await qoinMarkPaid(db, m);
      }
      return reply(200, { paid: applied, waiting: Math.max(0, waiting) });
    } catch {
      return reply(502, { error: "Couldn't read the Qoin chain just now. Please try again." });
    }
  }

  if (req.method === "POST" && path === "/portal") {
    const row = await db.prepare(`SELECT provider, customer_ref FROM subscriptions WHERE user_id=?`).bind(userId).first<{ provider: string; customer_ref: string | null }>();
    if (row?.provider === "stripe" && env.STRIPE_PORTAL_LINK?.startsWith("https://billing.stripe.com/") && !env.STRIPE_SECRET_KEY) {
      return reply(200, { url: env.STRIPE_PORTAL_LINK });
    }
    if (row?.provider === "stripe" && !env.STRIPE_SECRET_KEY) {
      return reply(503, { error: "The Stripe portal isn't configured. Contact support to manage your subscription." });
    }
    if (row?.provider !== "stripe" || !row.customer_ref || !procs.includes("stripe")) {
      return reply(400, { error: "Crypto plans are prepaid; there's nothing to cancel. Your plan ends at the paid-through date." });
    }
    try {
      const p = await stripePost(env, "billing_portal/sessions", { customer: row.customer_ref, return_url: `${back}/` }, f);
      return reply(200, { url: p.url });
    } catch {
      return reply(502, { error: "The billing portal is unavailable. Please try again." });
    }
  }
  return reply(404, { error: "unknown billing route" });
}
