// Payment engine for Finux Build Pro.
// Two processors behind one interface:
//   - Stripe: cards, recurring monthly subscription, customer portal.
//   - BTCPay Server: self-hosted crypto, no middleman. Each settled invoice
//     adds 31 days of Pro (prepaid months, no auto-renew).
// Webhooks are signature-checked, applied once per event, and never move a
// subscription backwards because of an out-of-order delivery.
// The owner never pays and can't be downgraded by a webhook.

import type { D1Like } from "./billing.ts";
import { PLANS, ownerIds, resolvePlan } from "./plans.ts";

export type ProcessorId = "stripe" | "btcpay";

export interface PayEnv {
  OWNER_USER_IDS?: string;
  PUBLIC_URL?: string; // e.g. https://build.finux.tech
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_PRO?: string;
  /** No-code alternative to the API: a Stripe Payment Link (https://buy.stripe.com/...) for the Pro subscription. */
  STRIPE_PAYMENT_LINK?: string;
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
  | {
      kind: "set";
      provider: ProcessorId;
      eventId: string;
      type: string;
      at: number; // event time, unix ms
      userId: string | null; // null: find the user by the subscription id (Payment Link subscriptions carry no metadata)
      status: "active" | "trialing" | "past_due" | "canceled";
      periodEnd: number;
      externalRef: string | null;
      customerRef: string | null;
    }
  | { kind: "extend"; provider: ProcessorId; eventId: string; type: string; at: number; userId: string; days: number; externalRef: string };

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
  const sigs = parts.filter(([k]) => k === "v1").map(([, v]) => v);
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

export function stripeEvent(evt: any): PayEvent {
  const base = { provider: "stripe" as const, eventId: String(evt.id), type: String(evt.type) };
  // Payment Link checkout: the app adds ?client_reference_id=<account id> to the link, so the
  // finished checkout says who paid. Pro starts now; the subscription's own events keep it in sync.
  if (evt.type === "checkout.session.completed") {
    const s = evt.data?.object ?? {};
    const userId = String(s.client_reference_id ?? "");
    const subId = typeof s.subscription === "string" ? s.subscription : s.subscription?.id;
    if (s.mode !== "subscription" || !USER_ID_RE.test(userId) || !subId || (s.payment_status !== "paid" && s.payment_status !== "no_payment_required")) {
      return { kind: "ignore", ...base };
    }
    return {
      kind: "set", ...base, at: Number(evt.created) * 1000, userId, status: "active",
      periodEnd: Number(evt.created) * 1000 + 32 * 86_400_000, // provisional until the subscription event lands
      externalRef: subId,
      customerRef: typeof s.customer === "string" ? s.customer : s.customer?.id ?? null,
    };
  }
  if (!String(evt.type).startsWith("customer.subscription.")) return { kind: "ignore", ...base };
  const sub = evt.data?.object ?? {};
  const userId = typeof sub.metadata?.user_id === "string" ? sub.metadata.user_id : null;
  const status = evt.type === "customer.subscription.deleted" ? "canceled" : stripeStatus(String(sub.status));
  // current_period_end moved onto subscription items in newer API versions.
  const end = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  if (!status || !Number.isFinite(end) || (!userId && !sub.id)) return { kind: "ignore", ...base };
  return {
    kind: "set",
    ...base,
    at: Number(evt.created) * 1000,
    userId,
    status,
    periodEnd: Number(end) * 1000,
    externalRef: sub.id ?? null,
    customerRef: typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null,
  };
}

async function stripePost(env: PayEnv, path: string, form: Record<string, string>, f: Fetch): Promise<any> {
  const res = await f(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Stripe: ${j.error?.message ?? `HTTP ${res.status}`}`);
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
export async function applyEvent(db: D1Like, env: PayEnv, ev: PayEvent, now = Date.now()): Promise<"applied" | "duplicate" | "ignored"> {
  if (ev.kind === "set" && !ev.userId) {
    // A subscription bought through the Payment Link: find whose it is by its id.
    const row = ev.externalRef
      ? await db.prepare(`SELECT user_id FROM subscriptions WHERE provider='stripe' AND external_ref=?`).bind(ev.externalRef).first<{ user_id: string }>()
      : null;
    // Not linked yet (this event beat checkout.session.completed): don't record it, so Stripe's retry can apply it later.
    if (!row) return "ignored";
    ev = { ...ev, userId: row.user_id };
  }
  const userId = ev.kind === "ignore" ? null : ev.userId;
  const first = await db
    .prepare(`INSERT OR IGNORE INTO payment_events (provider, event_id, user_id, type, received) VALUES (?, ?, ?, ?, ?)`)
    .bind(ev.provider, ev.eventId, userId, ev.type, now)
    .run();
  if (first.meta.changes === 0) return "duplicate";
  if (ev.kind === "ignore" || ownerIds(env).has(ev.userId!)) return "ignored";

  if (ev.kind === "set") {
    await db
      .prepare(
        `INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, external_ref, customer_ref, last_event_at, updated)
         VALUES (?, 'pro', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           plan='pro', status=excluded.status, current_period_end=excluded.current_period_end, provider=excluded.provider,
           external_ref=excluded.external_ref, customer_ref=COALESCE(excluded.customer_ref, subscriptions.customer_ref),
           last_event_at=excluded.last_event_at, updated=excluded.updated
         WHERE excluded.last_event_at >= subscriptions.last_event_at`,
      )
      .bind(ev.userId, ev.status, ev.periodEnd, ev.provider, ev.externalRef, ev.customerRef, ev.at, now)
      .run();
  } else {
    // Prepaid: extend from whichever is later, now or the current paid-through date.
    const add = ev.days * 86_400_000;
    await db
      .prepare(
        `INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, external_ref, last_event_at, updated)
         VALUES (?, 'pro', 'active', ?, 'btcpay', ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           plan='pro', status='active', provider='btcpay', external_ref=excluded.external_ref,
           current_period_end=MAX(subscriptions.current_period_end, ?) + ?,
           last_event_at=MAX(subscriptions.last_event_at, excluded.last_event_at), updated=excluded.updated`,
      )
      .bind(ev.userId, now + add, ev.externalRef, ev.at, now, now, add)
      .run();
  }
  await db
    .prepare(`INSERT INTO audit_events (actor, action, target, detail, created) VALUES ('payments', 'plan.change', ?, ?, ?)`)
    .bind(ev.userId, JSON.stringify({ provider: ev.provider, event: ev.type, ref: ev.externalRef }), now)
    .run();
  return "applied";
}

// ---------- HTTP routes ----------
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The Payment Link, if it's a real buy.stripe.com link. */
function paymentLink(env: PayEnv): string | null {
  try {
    const u = new URL(env.STRIPE_PAYMENT_LINK ?? "");
    return u.protocol === "https:" && u.hostname === "buy.stripe.com" ? u.toString() : null;
  } catch { return null; }
}

export function enabledProcessors(env: PayEnv): ProcessorId[] {
  const out: ProcessorId[] = [];
  if (env.STRIPE_WEBHOOK_SECRET && ((env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_PRO) || paymentLink(env))) out.push("stripe");
  if (env.BTCPAY_URL && env.BTCPAY_STORE_ID && env.BTCPAY_API_KEY && env.BTCPAY_WEBHOOK_SECRET) out.push("btcpay");
  return out;
}

/**
 * Mount under /api/billing/*. `userId` is the signed-in user (null for webhooks,
 * which authenticate by signature instead). Browser routes still need the
 * existing X-Finux: build header check before this is called.
 */
export async function handleBilling(req: Request, env: PayEnv, db: D1Like, userId: string | null, f: Fetch = fetch): Promise<Response> {
  const path = new URL(req.url).pathname.replace(/^.*\/api\/billing/, "");
  const procs = enabledProcessors(env);

  if (req.method === "POST" && path === "/webhook/stripe") {
    if (!procs.includes("stripe")) return reply(404, { error: "not enabled" });
    const raw = await req.text();
    if (!(await stripeVerify(raw, req.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET!))) return reply(400, { error: "bad signature" });
    return reply(200, { result: await applyEvent(db, env, stripeEvent(JSON.parse(raw))) });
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
    return reply(200, { processors: procs, price: { pro: PLANS.pro.priceCents, currency: "USD" }, owner: ownerIds(env).has(userId) });
  }
  if (ownerIds(env).has(userId)) return reply(400, { error: "The owner account doesn't need a plan." });
  const back = env.PUBLIC_URL ?? new URL(req.url).origin;

  if (req.method === "POST" && path === "/checkout") {
    const { processor } = (await req.json().catch(() => ({}))) as { processor?: ProcessorId };
    if (!processor || !procs.includes(processor)) return reply(400, { error: "Payment method not available." });
    const current = await db
      .prepare(`SELECT plan, status, current_period_end, provider, customer_ref FROM subscriptions WHERE user_id=?`)
      .bind(userId)
      .first<{ plan: string; status: string; current_period_end: number; provider: string; customer_ref: string | null }>();
    // A second checkout would start a second subscription and charge twice.
    if (current && resolvePlan(userId, env, { plan: current.plan, status: current.status, currentPeriodEnd: current.current_period_end } as any).id === "pro") {
      return reply(409, { error: "You're already on Pro. Use Manage plan to change or cancel it." });
    }
    try {
      if (processor === "stripe" && paymentLink(env) && !(env.STRIPE_SECRET_KEY && env.STRIPE_PRICE_PRO)) {
        // No API key: send them to the Payment Link, tagged with their account so the webhook knows who paid.
        const u = new URL(paymentLink(env)!);
        u.searchParams.set("client_reference_id", userId);
        return reply(200, { url: u.toString() });
      }
      if (processor === "stripe") {
        // Reuse the Stripe customer from an earlier subscription so their history and card stay in one place.
        const who: Record<string, string> = current?.provider === "stripe" && current.customer_ref ? { customer: current.customer_ref } : {};
        const s = await stripePost(env, "checkout/sessions", {
          ...who,
          mode: "subscription",
          "line_items[0][price]": env.STRIPE_PRICE_PRO!,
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
    } catch (e: any) {
      return reply(502, { error: String(e?.message ?? "Checkout failed").slice(0, 200) });
    }
  }

  if (req.method === "POST" && path === "/portal") {
    const row = await db.prepare(`SELECT provider, customer_ref FROM subscriptions WHERE user_id=?`).bind(userId).first<{ provider: string; customer_ref: string | null }>();
    if (row?.provider === "stripe" && env.STRIPE_PORTAL_LINK?.startsWith("https://billing.stripe.com/") && !env.STRIPE_SECRET_KEY) {
      return reply(200, { url: env.STRIPE_PORTAL_LINK });
    }
    if (row?.provider !== "stripe" || !row.customer_ref || !procs.includes("stripe")) {
      return reply(400, { error: "Crypto plans are prepaid; there's nothing to cancel. Pro ends at the paid-through date." });
    }
    try {
      const p = await stripePost(env, "billing_portal/sessions", { customer: row.customer_ref, return_url: `${back}/` }, f);
      return reply(200, { url: p.url });
    } catch (e: any) {
      return reply(502, { error: String(e?.message ?? "Portal failed").slice(0, 200) });
    }
  }
  return reply(404, { error: "unknown billing route" });
}
