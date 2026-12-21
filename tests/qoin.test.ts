import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { handleBilling, enabledProcessors, type PayEnv } from "../lib/payments.ts";
import { parseQoin, showQoin, qoinPlans } from "../lib/qoin.ts";

const NET = "a".repeat(64);
const SHOP = "b".repeat(64);
const ENV: PayEnv = {
  OWNER_USER_IDS: "jacob",
  QOIN_CHAIN_URL: "https://see.example/api/chain",
  QOIN_NETWORK_ID: NET,
  QOIN_PAY_TO: SHOP,
  QOIN_PRICE_PRO: "13.37013370",
  QOIN_PRICE_LIGHT: "5",
  QOIN_CONFIRMATIONS: "3",
};
const call = (path: string, body: unknown, env: PayEnv, db: any, user: string | null, f?: typeof fetch) =>
  handleBilling(new Request(`https://x/api/billing${path}`, { method: "POST", body: JSON.stringify(body) }), env, db, user, f);

function chainWith(blocks: any[], height: number, network = NET): typeof fetch {
  return (async () => new Response(JSON.stringify({ network: "QOIN", network_id: network, height, verified: true, blocks }), { status: 200 })) as any;
}
const block = (h: number, id: string, recipient: string, amount: string, time = Math.floor(Date.now() / 1000)) =>
  ({ height: h, id: id.repeat(64).slice(0, 64), time, payment: { recipient, amount } });

test("Qoin amounts parse and print exactly", () => {
  assert.equal(parseQoin("13.37013370"), 1_337_013_370);
  assert.equal(parseQoin("5"), 500_000_000);
  assert.equal(parseQoin("0.00000001"), 1);
  for (const bad of ["", "-1", "1.123456789", "1e3", "0", "abc"]) assert.equal(parseQoin(bad), null, bad);
  assert.equal(showQoin(1_337_013_370), "13.37013370");
});

test("Qoin checkout stays off until every setting is present", () => {
  assert.deepEqual(qoinPlans({}), []);
  assert.deepEqual(qoinPlans({ ...ENV, QOIN_CHAIN_URL: "http://see.example/api/chain" }), []);
  assert.deepEqual(qoinPlans({ ...ENV, QOIN_PAY_TO: "name.qoin.me" }), []);
  assert.deepEqual(qoinPlans({ ...ENV, QOIN_PRICE_LIGHT: undefined }), ["pro"]);
  assert.ok(!enabledProcessors({}).includes("qoin"));
  assert.ok(enabledProcessors(ENV).includes("qoin"));
});

test("Qoin routes answer 404 while it's off", async () => {
  const { db } = database();
  const r = await call("/qoin/invoice", { plan: "pro" }, {}, db, "alice");
  assert.equal(r.status, 404);
});

test("each open invoice gets its own exact amount, reused for the same buyer", async () => {
  const { db } = database();
  const a1 = await (await call("/qoin/invoice", { plan: "pro" }, ENV, db, "alice")).json() as any;
  const a2 = await (await call("/qoin/invoice", { plan: "pro" }, ENV, db, "alice")).json() as any;
  const b1 = await (await call("/qoin/invoice", { plan: "pro" }, ENV, db, "bob")).json() as any;
  assert.equal(a1.amount, a2.amount);
  assert.notEqual(a1.amount, b1.amount);
  assert.equal(a1.payTo, SHOP);
  const atoms = parseQoin(a1.amount)!;
  assert.ok(atoms > 1_337_013_370 && atoms <= 1_337_013_370 + 99_999);
});

test("a confirmed payment of the exact amount gives 31 days of the plan, once", async () => {
  const { db, raw } = database();
  const inv = await (await call("/qoin/invoice", { plan: "pro" }, ENV, db, "alice")).json() as any;
  const f = chainWith([block(1, "1", SHOP, inv.amount)], 5);
  const r = await (await call("/qoin/check", {}, ENV, db, "alice", f)).json() as any;
  assert.deepEqual(r, { paid: 1, waiting: 0 });
  const sub = raw.prepare(`SELECT * FROM subscriptions WHERE user_id='alice'`).get() as any;
  assert.equal(sub.plan, "pro");
  assert.equal(sub.provider, "qoin");
  assert.ok(sub.current_period_end > Date.now() + 30 * 86_400_000);
  const again = await (await call("/qoin/check", {}, ENV, db, "alice", f)).json() as any;
  assert.deepEqual(again, { paid: 0, waiting: 0 });
  const end = (raw.prepare(`SELECT current_period_end e FROM subscriptions WHERE user_id='alice'`).get() as any).e;
  assert.equal(end, sub.current_period_end);
});

test("Light bought with Qoin is Light, not Pro", async () => {
  const { db, raw } = database();
  const inv = await (await call("/qoin/invoice", { plan: "light" }, ENV, db, "alice")).json() as any;
  await call("/qoin/check", {}, ENV, db, "alice", chainWith([block(1, "2", SHOP, inv.amount)], 4));
  assert.equal((raw.prepare(`SELECT plan FROM subscriptions WHERE user_id='alice'`).get() as any).plan, "light");
});

test("unconfirmed, wrong-amount, wrong-recipient and too-old payments grant nothing", async () => {
  const { db, raw } = database();
  const inv = await (await call("/qoin/invoice", { plan: "pro" }, ENV, db, "alice")).json() as any;
  const old = Math.floor(Date.now() / 1000) - 3600;
  const blocks = [
    block(3, "3", SHOP, inv.amount), // only 2 confirmations at height 5
    block(1, "4", SHOP, "13.37013370"), // the bare price, not this invoice's amount
    block(1, "5", "c".repeat(64), inv.amount),
    block(0, "6", SHOP, inv.amount, old),
  ];
  const r = await (await call("/qoin/check", {}, ENV, db, "alice", chainWith(blocks, 5))).json() as any;
  assert.deepEqual(r, { paid: 0, waiting: 1 });
  assert.equal(raw.prepare(`SELECT * FROM subscriptions WHERE user_id='alice'`).get(), undefined);
});

test("a payment on another network (like a zero-value test chain) is refused", async () => {
  const { db, raw } = database();
  const inv = await (await call("/qoin/invoice", { plan: "pro" }, ENV, db, "alice")).json() as any;
  const r = await call("/qoin/check", {}, ENV, db, "alice", chainWith([block(1, "7", SHOP, inv.amount)], 5, "f".repeat(64)));
  assert.equal(r.status, 502);
  assert.equal(raw.prepare(`SELECT * FROM subscriptions WHERE user_id='alice'`).get(), undefined);
});

test("one block can't pay for two buyers", async () => {
  const { db, raw } = database();
  const a = await (await call("/qoin/invoice", { plan: "pro" }, ENV, db, "alice")).json() as any;
  await call("/qoin/invoice", { plan: "pro" }, ENV, db, "bob");
  // Bob checks against the block that already paid Alice.
  await call("/qoin/check", {}, ENV, db, "alice", chainWith([block(1, "8", SHOP, a.amount)], 5));
  const bob = await (await call("/qoin/check", {}, ENV, db, "bob", chainWith([block(1, "8", SHOP, a.amount)], 5))).json() as any;
  assert.equal(bob.paid, 0);
  assert.equal(raw.prepare(`SELECT * FROM subscriptions WHERE user_id='bob'`).get(), undefined);
});

test("a Stripe subscriber can't also pay in Qoin", async () => {
  const { db, raw } = database();
  raw.prepare(`INSERT INTO subscriptions (user_id, plan, status, current_period_end, provider, updated) VALUES ('alice','pro','active',?, 'stripe', 0)`).run(Date.now() + 1e9);
  const r = await call("/qoin/invoice", { plan: "pro" }, ENV, db, "alice");
  assert.equal(r.status, 409);
});

test("Stripe checkout doesn't treat Qoin as a card processor", async () => {
  const { db } = database();
  const r = await call("/checkout", { processor: "qoin", plan: "pro" }, ENV, db, "alice");
  assert.equal(r.status, 400);
});
