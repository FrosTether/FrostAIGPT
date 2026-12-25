import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { database } from "./database.ts";
import { createHmac } from "node:crypto";
import { resolvePlan } from "../lib/plans.ts";
import { stripeVerify, stripeEvent, btcpayVerify, applyEvent, handleBilling, type PayEnv } from "../lib/payments.ts";

const d1 = database;

const ENV: PayEnv = {
  OWNER_USER_IDS: "jacob",
  PUBLIC_URL: "https://build.finux.tech",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  STRIPE_PRICE_PRO: "price_123",
  BTCPAY_URL: "https://pay.example",
  BTCPAY_STORE_ID: "store1",
  BTCPAY_API_KEY: "btckey",
  BTCPAY_WEBHOOK_SECRET: "btcsecret",
};
const stripeSig = (body: string, t = Math.floor(Date.now() / 1000)) =>
  `t=${t},v1=${createHmac("sha256", ENV.STRIPE_WEBHOOK_SECRET!).update(`${t}.${body}`).digest("hex")}`;
const btcSig = (body: string) => `sha256=${createHmac("sha256", ENV.BTCPAY_WEBHOOK_SECRET!).update(body).digest("hex")}`;
const subEvt = (id: string, type: string, status: string, created: number, end: number, newShape = false) => ({
  id, type, created,
  data: { object: { id: "sub_1", customer: "cus_1", status, metadata: { user_id: "alice" },
    items: { data: [{ price: { id: ENV.STRIPE_PRICE_PRO }, ...(newShape ? { current_period_end: end } : {}) }] }, ...(newShape ? {} : { current_period_end: end }) } },
});
const sub = (raw: DatabaseSync, u = "alice") => raw.prepare(`SELECT * FROM subscriptions WHERE user_id=?`).get(u) as any;
const asSub = (r: any) => r && { plan: r.plan, status: r.status, currentPeriodEnd: r.current_period_end };

test("Stripe signature: valid, tampered, wrong secret, stale", async () => {
  const body = '{"a":1}';
  assert.equal(await stripeVerify(body, stripeSig(body), ENV.STRIPE_WEBHOOK_SECRET!), true);
  assert.equal(await stripeVerify('{"a":2}', stripeSig(body), ENV.STRIPE_WEBHOOK_SECRET!), false);
  assert.equal(await stripeVerify(body, stripeSig(body), "whsec_other"), false);
  assert.equal(await stripeVerify(body, stripeSig(body, Math.floor(Date.now() / 1000) - 3600), ENV.STRIPE_WEBHOOK_SECRET!), false);
  assert.equal(await stripeVerify(body, null, ENV.STRIPE_WEBHOOK_SECRET!), false);
});

test("Stripe lifecycle: active grants Pro, out-of-order ignored, duplicate once, deleted revokes", async () => {
  const { db, raw } = d1();
  const t = Math.floor(Date.now() / 1000);
  const end = t + 30 * 86400;
  assert.equal(await applyEvent(db, ENV, stripeEvent(subEvt("e1", "customer.subscription.created", "active", t, end, true))), "applied");
  assert.equal(resolvePlan("alice", ENV, asSub(sub(raw))).id, "pro");
  assert.equal(sub(raw).customer_ref, "cus_1");
  assert.equal(await applyEvent(db, ENV, stripeEvent(subEvt("e1", "customer.subscription.created", "active", t, end))), "duplicate");
  await applyEvent(db, ENV, stripeEvent(subEvt("e3", "customer.subscription.deleted", "canceled", t + 10, end)));
  // An older "active" event arriving late must not resurrect the plan.
  await applyEvent(db, ENV, stripeEvent(subEvt("e2", "customer.subscription.updated", "active", t + 5, end)));
  assert.equal(sub(raw).status, "canceled");
  assert.equal(resolvePlan("alice", ENV, asSub(sub(raw))).id, "free");
});

test("Stripe incomplete payment grants nothing; unrelated events ignored", async () => {
  const { db, raw } = d1();
  const t = Math.floor(Date.now() / 1000);
  assert.equal(await applyEvent(db, ENV, stripeEvent(subEvt("e1", "customer.subscription.created", "incomplete", t, t + 999))), "ignored");
  assert.equal(await applyEvent(db, ENV, stripeEvent({ id: "e2", type: "invoice.paid", data: { object: {} } })), "ignored");
  assert.equal(sub(raw), undefined);
});

test("owner is never changed by a webhook and can't check out", async () => {
  const { db, raw } = d1();
  const e = subEvt("e1", "customer.subscription.deleted", "canceled", 1, 2);
  e.data.object.metadata.user_id = "jacob";
  assert.equal(await applyEvent(db, ENV, stripeEvent(e)), "ignored");
  assert.equal(sub(raw, "jacob"), undefined);
  const r = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe"}' }), ENV, db, "jacob");
  assert.equal(r.status, 400);
});

test("Stripe checkout request shape (USD price set in Stripe)", async () => {
  const { db } = d1();
  let seen: any;
  const f = (async (url: string, init: any) => { seen = { url, init }; return new Response(JSON.stringify({ url: "https://checkout.stripe.com/s" })); }) as any;
  const r = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe"}' }), ENV, db, "alice", f);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).url, "https://checkout.stripe.com/s");
  const form = new URLSearchParams(seen.init.body);
  assert.equal(seen.url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(form.get("mode"), "subscription");
  assert.equal(form.get("subscription_data[metadata][user_id]"), "alice");
  assert.equal(form.get("line_items[0][price]"), "price_123");
  assert.equal(seen.init.headers.authorization, "Bearer sk_test_x");
});

test("Stripe webhook route rejects bad signatures and applies good ones", async () => {
  const { db, raw } = d1();
  const t = Math.floor(Date.now() / 1000);
  const body = JSON.stringify(subEvt("e9", "customer.subscription.created", "active", t, t + 86400));
  const bad = await handleBilling(new Request("https://x/api/billing/webhook/stripe", { method: "POST", body, headers: { "stripe-signature": "t=1,v1=00" } }), ENV, db, null);
  assert.equal(bad.status, 400);
  assert.equal(sub(raw), undefined);
  const ok = await handleBilling(new Request("https://x/api/billing/webhook/stripe", { method: "POST", body, headers: { "stripe-signature": stripeSig(body) } }), ENV, db, null);
  assert.equal(ok.status, 200);
  assert.equal(sub(raw).status, "active");
});

test("BTCPay: USD invoice creation, settled invoice adds 31 days, re-delivery once, unsettled ignored", async () => {
  const { db, raw } = d1();
  const invoices: Record<string, any> = {
    inv1: { status: "Settled", currency: "USD", amount: "13.00", metadata: { finuxUserId: "alice", finuxPlan: "pro" } },
    inv2: { status: "Settled", currency: "USD", amount: "13.00", metadata: { finuxUserId: "alice", finuxPlan: "pro" } },
    inv3: { status: "Processing", currency: "USD", amount: "13.00", metadata: { finuxUserId: "alice", finuxPlan: "pro" } },
    cheap: { status: "Settled", currency: "USD", amount: "0.01", metadata: { finuxUserId: "alice", finuxPlan: "pro" } },
  };
  let created: any;
  const f = (async (url: string, init: any = {}) => {
    if (init.method === "POST") { created = JSON.parse(init.body); return new Response(JSON.stringify({ checkoutLink: "https://pay.example/i/new" })); }
    return new Response(JSON.stringify(invoices[url.split("/").pop()!]));
  }) as any;

  const c = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"btcpay"}' }), ENV, db, "alice", f);
  assert.equal((await c.json()).url, "https://pay.example/i/new");
  assert.deepEqual([created.amount, created.currency, created.metadata.finuxUserId], ["13.00", "USD", "alice"]);

  const hook = async (invoiceId: string, type = "InvoiceSettled") => {
    const body = JSON.stringify({ type, invoiceId, storeId: "store1", deliveryId: `d-${invoiceId}-${Math.random()}`, timestamp: Math.floor(Date.now() / 1000) });
    return handleBilling(new Request("https://x/api/billing/webhook/btcpay", { method: "POST", body, headers: { "btcpay-sig": btcSig(body) } }), ENV, db, null, f);
  };
  const day = 86_400_000;
  await hook("inv1");
  const end1 = sub(raw).current_period_end;
  assert.ok(Math.abs(end1 - (Date.now() + 31 * day)) < 5000);
  assert.equal((await (await hook("inv1")).json()).result, "duplicate"); // redelivered: no extra month
  await hook("inv2");
  assert.equal(sub(raw).current_period_end, end1 + 31 * day); // second month stacks
  assert.equal((await (await hook("inv3")).json()).result, "ignored");
  assert.equal((await (await hook("cheap")).json()).result, "ignored");
  assert.equal(resolvePlan("alice", ENV, asSub(sub(raw))).id, "pro");

  const forged = await handleBilling(new Request("https://x/api/billing/webhook/btcpay", { method: "POST", body: "{}", headers: { "btcpay-sig": "sha256=00" } }), ENV, db, null, f);
  assert.equal(forged.status, 400);
});

test("BTCPay signature helper", async () => {
  assert.equal(await btcpayVerify("x", btcSig("x"), ENV.BTCPAY_WEBHOOK_SECRET!), true);
  assert.equal(await btcpayVerify("y", btcSig("x"), ENV.BTCPAY_WEBHOOK_SECRET!), false);
});

test("processors stay off until configured; portal explains prepaid crypto", async () => {
  const { db } = d1();
  const r = await handleBilling(new Request("https://x/api/billing/options"), { OWNER_USER_IDS: "jacob" }, db, "alice");
  assert.deepEqual((await r.json()).processors, []);
  const p = await handleBilling(new Request("https://x/api/billing/portal", { method: "POST" }), ENV, db, "alice");
  assert.equal(p.status, 400);
});

test("Stripe checkout: an active Pro user can't subscribe twice; a returning customer is reused", async () => {
  const { db, raw } = d1();
  let seen: any = null;
  const f = (async (url: string, init: any) => { seen = { url, init }; return new Response(JSON.stringify({ url: "https://checkout.stripe.com/s" })); }) as any;
  const now = Date.now();
  raw.prepare(`INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, customer_ref, last_event_at, updated) VALUES ('alice','pro','active',?,'stripe','cus_9',0,0)`).run(now + 86_400_000);
  const dup = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe"}' }), ENV, db, "alice", f);
  assert.equal(dup.status, 409);
  assert.equal(seen, null);
  raw.prepare(`UPDATE subscriptions SET status='canceled' WHERE user_id='alice'`).run();
  const again = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe"}' }), ENV, db, "alice", f);
  assert.equal(again.status, 200);
  assert.equal(new URLSearchParams((seen as any).init.body).get("customer"), "cus_9");
});

const LINK_ENV: PayEnv = { OWNER_USER_IDS: "jacob", STRIPE_WEBHOOK_SECRET: "whsec_test", STRIPE_PAYMENT_LINK_ID: "plink_test", STRIPE_PAYMENT_LINK: "https://buy.stripe.com/test_abc", STRIPE_PORTAL_LINK: "https://billing.stripe.com/p/login/xyz" };
const FK = "fk_" + "a".repeat(40);

test("Payment Link: checkout opens the link tagged with the account; payment turns Pro on; renewals and cancels follow", async () => {
  const { db, raw } = d1();
  const c = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe"}' }), LINK_ENV, db, FK);
  assert.equal(c.status, 200);
  const url = new URL((await c.json()).url);
  assert.equal(url.hostname, "buy.stripe.com");
  assert.equal(url.searchParams.get("client_reference_id"), FK);
  const t = Math.floor(Date.now() / 1000);
  // The subscription event can arrive before the checkout one: retain its actual period even if there is no retry.
  const early = { id: "evs0", type: "customer.subscription.created", created: t, data: { object: { id: "sub_L", customer: "cus_L", status: "active", items: { data: [{ current_period_end: t + 30 * 86400 }] } } } };
  assert.equal(await applyEvent(db, LINK_ENV, stripeEvent(early)), "ignored");
  const done = { id: "evc1", type: "checkout.session.completed", created: t, data: { object: { mode: "subscription", payment_status: "paid", amount_subtotal: 1300, amount_total: 1300, currency: "usd", payment_link: "plink_test", client_reference_id: FK, subscription: "sub_L", customer: "cus_L" } } };
  const body = JSON.stringify(done);
  const hook = await handleBilling(new Request("https://x/api/billing/webhook/stripe", { method: "POST", body, headers: { "stripe-signature": stripeSig(body) } }), LINK_ENV, db, null);
  assert.equal((await hook.json()).result, "applied");
  assert.equal(resolvePlan(FK, LINK_ENV, asSub(sub(raw, FK))).id, "pro");
  assert.equal(sub(raw, FK).current_period_end, (t + 30 * 86400) * 1000);
  assert.equal(await applyEvent(db, LINK_ENV, stripeEvent(early)), "applied"); // a retry is harmless
  assert.equal(sub(raw, FK).current_period_end, (t + 30 * 86400) * 1000);
  const cancel = { id: "evs2", type: "customer.subscription.deleted", created: t + 5, data: { object: { id: "sub_L", customer: "cus_L", status: "canceled", items: { data: [{ current_period_end: t + 30 * 86400 }] } } } };
  assert.equal(await applyEvent(db, LINK_ENV, stripeEvent(cancel)), "applied");
  assert.equal(resolvePlan(FK, LINK_ENV, asSub(sub(raw, FK))).id, "free");
});

test("Payment Link: a bad account id or unpaid checkout grants nothing; Manage opens the portal link", async () => {
  const { db, raw } = d1();
  const t = Math.floor(Date.now() / 1000);
  for (const [id, obj] of [["e1", { mode: "subscription", payment_status: "unpaid", client_reference_id: FK, subscription: "sub_X" }], ["e2", { mode: "subscription", payment_status: "paid", client_reference_id: "jacob' OR 1=1", subscription: "sub_X" }]] as const) {
    assert.equal(await applyEvent(db, LINK_ENV, stripeEvent({ id, type: "checkout.session.completed", created: t, data: { object: obj } })), "ignored");
  }
  assert.equal(sub(raw, FK), undefined);
  raw.prepare(`INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, external_ref, customer_ref, last_event_at, updated) VALUES (?, 'pro', 'active', ?, 'stripe', 'sub_Y', 'cus_Y', 0, 0)`).run(FK, Date.now() + 1e9);
  const p = await handleBilling(new Request("https://x/api/billing/portal", { method: "POST" }), LINK_ENV, db, FK);
  assert.equal((await p.json()).url, "https://billing.stripe.com/p/login/xyz");
});

const checkout = (extra = {}) => ({
  id: "evt_link", type: "checkout.session.completed", created: 100,
  data: { object: { mode: "subscription", payment_status: "paid", client_reference_id: FK,
    subscription: "sub_1", customer: "cus_1", amount_subtotal: 1300, amount_total: 1300,
    currency: "usd", payment_link: LINK_ENV.STRIPE_PAYMENT_LINK_ID, ...extra } },
});
async function deliver(db: ReturnType<typeof d1>["db"], evt: unknown, env = LINK_ENV) {
  const body = JSON.stringify(evt);
  return handleBilling(new Request("https://x/api/billing/webhook/stripe", {
    method: "POST", body, headers: { "stripe-signature": stripeSig(body) },
  }), env, db, null);
}

test("Stripe requires the right configured link, payment, currency, price and customer", async () => {
  for (const extra of [{ payment_status: "no_payment_required" }, { payment_link: "plink_other" },
    { currency: "eur" }, { amount_total: 0 }, { amount_subtotal: 10 }, { customer: "cus_wrong" }]) {
    const { db, raw } = d1();
    await deliver(db, subEvt("evt_sub", "customer.subscription.created", "active", 99, 888));
    await deliver(db, checkout(extra));
    assert.equal(sub(raw, FK), undefined);
    assert.equal(sub(raw), undefined, "Payment Link mode must ignore subscription metadata");
  }
  const { db, raw } = d1();
  const other = subEvt("wrong", "customer.subscription.created", "active", 99, 888);
  other.data.object.items.data[0].price.id = "price_other";
  await deliver(db, other, ENV);
  assert.equal(sub(raw), undefined);
});

test("checkout first waits for the actual subscription, and a tied cancellation wins", async () => {
  const { db, raw } = d1();
  await deliver(db, checkout());
  assert.equal(sub(raw, FK), undefined);
  await deliver(db, subEvt("sub", "customer.subscription.created", "active", 99, 888));
  assert.equal(sub(raw, FK).current_period_end, 888000);
  await deliver(db, subEvt("del", "customer.subscription.deleted", "canceled", 101, 888));
  await deliver(db, subEvt("upd", "customer.subscription.updated", "active", 101, 889));
  assert.equal(sub(raw, FK).status, "canceled");
  assert.equal((await (await deliver(db, checkout())).json()).result, "duplicate");
});

test("failed Stripe write rolls back the receipt and can be retried", async () => {
  const { db, raw } = d1();
  const event = subEvt("retry", "customer.subscription.created", "active", 99, 888);
  raw.exec("CREATE TRIGGER temporary_failure BEFORE INSERT ON subscriptions BEGIN SELECT RAISE(ABORT,'busy'); END");
  assert.equal((await deliver(db, event, ENV)).status, 503);
  assert.equal(raw.prepare("SELECT count(*) AS n FROM payment_events").get()?.n, 0);
  raw.exec("DROP TRIGGER temporary_failure");
  assert.equal((await deliver(db, event, ENV)).status, 200);
  assert.equal(sub(raw).status, "active");
});

test("past-due users manage their subscription, and Stripe failures stay private", async () => {
  const { db, raw } = d1();
  const post = (path: string) => handleBilling(new Request("https://x/api/billing/" + path, {
    method: "POST", body: JSON.stringify({ processor: "stripe" })
  }), ENV, db, "alice", async () => Response.json({ error: { message: ENV.STRIPE_SECRET_KEY } }, { status: 400 }));
  const failure = await post("checkout");
  assert.equal(failure.status, 502);
  assert.equal((await failure.text()).includes(ENV.STRIPE_SECRET_KEY!), false);
  await deliver(db, subEvt("due", "customer.subscription.updated", "past_due", 99, 888), ENV);
  assert.equal(sub(raw).status, "past_due");
  assert.equal((await post("checkout")).status, 409);
  const portal = await post("portal");
  assert.equal(portal.status, 502);
  assert.equal((await portal.text()).includes(ENV.STRIPE_SECRET_KEY!), false);
  assert.equal(await stripeVerify("{}", "t=" + Math.floor(Date.now()/1000) + ",v1", ENV.STRIPE_WEBHOOK_SECRET!), false);
});

test("Light plan: its own Payment Link sells Light, a portal switch to the Pro price moves up to Pro", async () => {
  const env: PayEnv = { ...LINK_ENV, STRIPE_LIGHT_LINK: "https://buy.stripe.com/test_light", STRIPE_LIGHT_LINK_ID: "plink_light" };
  // Not for sale until its link is configured
  const off = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe","plan":"light"}' }), LINK_ENV, d1().db, FK);
  assert.equal(off.status, 400);
  const { db, raw } = d1();
  const c = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe","plan":"light"}' }), env, db, FK);
  assert.equal(new URL((await c.json()).url).pathname, "/test_light");
  const opts = await (await handleBilling(new Request("https://x/api/billing/options"), env, db, FK)).json();
  assert.deepEqual(opts.stripePlans, ["light", "pro"]);
  // The Light link at the Pro price is refused
  await deliver(db, checkout({ payment_link: "plink_light" }), env);
  assert.equal(sub(raw, FK), undefined);
  await deliver(db, { ...checkout({ payment_link: "plink_light", amount_subtotal: 500, amount_total: 500 }), id: "evt_light" }, env);
  const t = Math.floor(Date.now() / 1000);
  const s = (id: string, amount: number, at: number) => ({ id, type: "customer.subscription.updated", created: at, data: { object: { id: "sub_1", customer: "cus_1", status: "active", items: { data: [{ price: { unit_amount: amount }, current_period_end: t + 30 * 86400 }] } } } });
  await deliver(db, s("evl", 500, 101), env);
  assert.equal(resolvePlan(FK, env, asSub(sub(raw, FK))).id, "light");
  // Light users can't open a second subscription
  assert.equal((await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe","plan":"pro"}' }), env, db, FK)).status, 409);
  await deliver(db, s("evp", 1300, 102), env);
  assert.equal(resolvePlan(FK, env, asSub(sub(raw, FK))).id, "pro");
});

test("Payment Links without plink_ ids: the exact amount paid picks the plan (Jacob, Dec 25)", async () => {
  const env: PayEnv = { OWNER_USER_IDS: "jacob", STRIPE_WEBHOOK_SECRET: "whsec_test", STRIPE_PAYMENT_LINK: "https://buy.stripe.com/test_pro", STRIPE_LIGHT_LINK: "https://buy.stripe.com/test_light" };
  const opts = await (await handleBilling(new Request("https://x/api/billing/options"), env, d1().db, FK)).json();
  assert.deepEqual(opts.stripePlans, ["light", "pro"]);
  const c = await handleBilling(new Request("https://x/api/billing/checkout", { method: "POST", body: '{"processor":"stripe","plan":"light"}' }), env, d1().db, FK);
  assert.equal(new URL((await c.json()).url).pathname, "/test_light");

  // $13 through any of his links gives Pro.
  const pro = d1();
  await deliver(pro.db, checkout({ payment_link: "plink_any13" }), env);
  assert.equal(pro.raw.prepare(`SELECT plan FROM stripe_state WHERE subscription_id='sub_1'`).get()?.plan, "pro");

  // $5 through another link gives Light.
  const light = d1();
  await deliver(light.db, checkout({ payment_link: "plink_other5", amount_subtotal: 500, amount_total: 500 }), env);
  assert.equal(light.raw.prepare(`SELECT plan FROM stripe_state WHERE subscription_id='sub_1'`).get()?.plan, "light");

  // $12.99 isn't a plan price, and a checkout that didn't come from a Payment Link counts for nothing.
  const odd = d1();
  await deliver(odd.db, checkout({ payment_link: "plink_1299", amount_subtotal: 1299, amount_total: 1299 }), env);
  await deliver(odd.db, { ...checkout({ payment_link: null }), id: "evt_nolink" }, env);
  assert.equal(odd.raw.prepare(`SELECT * FROM stripe_state`).get(), undefined);
});
