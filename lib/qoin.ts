// Qoin (FrostQoin) checkout for Light and Pro (Jacob, Dec 20).
//
// Switched off until every QOIN_* setting below is present, which should only
// happen once FrostQoin mainnet is live. A Qoin payment has no note field, so
// each open invoice gets its own exact amount: the plan price plus a few atoms.
// LibreTY reads a public, read-only IceLynx chain view (GET /api/chain) and
// settles an invoice when a block on the configured network pays exactly that
// amount to the shop's Qoin id with enough confirmations. Like the BTCPay path,
// each payment is prepaid time (31 days) with no auto-renew.

import type { D1Like } from "./billing.ts";
import type { PaidPlanId } from "./plans.ts";

export const ATOMS_PER_QOIN = 100_000_000;
const HEX64 = /^[0-9a-f]{64}$/;
const INVOICE_MS = 24 * 3_600_000;
const CLOCK_SKEW_MS = 10 * 60_000;
const MAX_TAG = 99_999; // at most 0.00099999 QOIN on top of the price

export interface QoinEnv {
  /** https URL of an IceLynx /api/chain view of the network below. */
  QOIN_CHAIN_URL?: string;
  /** 64-hex network id that payments must be on (the mainnet id). Test networks never match. */
  QOIN_NETWORK_ID?: string;
  /** 64-hex Qoin id that receives payments. */
  QOIN_PAY_TO?: string;
  /** Monthly prices in QOIN, e.g. "13.37013370". A plan without a price isn't sold for Qoin. */
  QOIN_PRICE_LIGHT?: string;
  QOIN_PRICE_PRO?: string;
  /** Blocks on top of the paying block, including it. Default 10. */
  QOIN_CONFIRMATIONS?: string;
}

/** "13.37013370" -> 1337013370 atoms. Rejects anything that isn't a plain positive amount. */
export function parseQoin(s: string | undefined): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,8}))?$/.exec(String(s ?? "").trim());
  if (!m) return null;
  const atoms = Number(m[1]) * ATOMS_PER_QOIN + Number((m[2] ?? "").padEnd(8, "0"));
  return Number.isSafeInteger(atoms) && atoms > 0 ? atoms : null;
}

export function showQoin(atoms: number): string {
  return `${Math.floor(atoms / ATOMS_PER_QOIN)}.${String(atoms % ATOMS_PER_QOIN).padStart(8, "0")}`;
}

function chainUrl(env: QoinEnv): string | null {
  try {
    const u = new URL(env.QOIN_CHAIN_URL ?? "");
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch { return null; }
}

export function qoinPrice(env: QoinEnv, plan: PaidPlanId): number | null {
  return parseQoin(plan === "pro" ? env.QOIN_PRICE_PRO : env.QOIN_PRICE_LIGHT);
}

/** Plans someone can buy with Qoin right now. Empty means Qoin checkout is off. */
export function qoinPlans(env: QoinEnv): PaidPlanId[] {
  if (!chainUrl(env) || !HEX64.test(env.QOIN_NETWORK_ID ?? "") || !HEX64.test(env.QOIN_PAY_TO ?? "")) return [];
  return (["light", "pro"] as const).filter((p) => qoinPrice(env, p) !== null);
}

function confirmations(env: QoinEnv): number {
  const n = Number(env.QOIN_CONFIRMATIONS ?? 10);
  return Number.isSafeInteger(n) && n >= 1 && n <= 1000 ? n : 10;
}

export interface QoinInvoice { id: string; plan: PaidPlanId; atoms: number; amount: string; payTo: string; expires: number }

function randomInt(max: number): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return 1 + (b[0] % max);
}

/** Reuse the buyer's open invoice for this plan, or make one with an amount no other open invoice has. */
export async function qoinInvoice(db: D1Like, env: QoinEnv, userId: string, plan: PaidPlanId, now = Date.now()): Promise<QoinInvoice> {
  const price = qoinPrice(env, plan);
  if (price === null || !qoinPlans(env).includes(plan)) throw new Error("not for sale");
  const payTo = env.QOIN_PAY_TO!;
  await db.prepare(`UPDATE qoin_invoices SET status='expired' WHERE status='open' AND expires < ?`).bind(now - CLOCK_SKEW_MS).run();
  const open = await db.prepare(`SELECT id, atoms, expires FROM qoin_invoices WHERE user_id=? AND plan=? AND status='open' AND expires > ?`)
    .bind(userId, plan, now).first<{ id: string; atoms: number; expires: number }>();
  if (open && open.atoms >= price && open.atoms <= price + MAX_TAG) {
    return { id: open.id, plan, atoms: open.atoms, amount: showQoin(open.atoms), payTo, expires: open.expires };
  }
  for (let i = 0; i < 8; i++) {
    const id = `qi_${crypto.randomUUID().replace(/-/g, "")}`;
    const atoms = price + randomInt(MAX_TAG);
    try {
      await db.prepare(`INSERT INTO qoin_invoices (id, user_id, plan, atoms, created, expires, status) VALUES (?, ?, ?, ?, ?, ?, 'open')`)
        .bind(id, userId, plan, atoms, now, now + INVOICE_MS).run();
      return { id, plan, atoms, amount: showQoin(atoms), payTo, expires: now + INVOICE_MS };
    } catch { /* amount taken by another open invoice: pick again */ }
  }
  throw new Error("busy");
}

export interface QoinMatch { invoiceId: string; userId: string; plan: PaidPlanId; blockId: string; at: number }

/** Read the chain view and return this buyer's invoices that a confirmed block paid. Nothing is written. */
export async function qoinFindPayments(db: D1Like, env: QoinEnv, userId: string, f: typeof fetch = fetch): Promise<{ matches: QoinMatch[]; waiting: number }> {
  const url = chainUrl(env);
  if (!url || !qoinPlans(env).length) throw new Error("off");
  const invoices = (await db.prepare(`SELECT id, plan, atoms, created, expires FROM qoin_invoices WHERE user_id=? AND status='open'`)
    .bind(userId).all<{ id: string; plan: PaidPlanId; atoms: number; created: number; expires: number }>()).results ?? [];
  if (!invoices.length) return { matches: [], waiting: 0 };
  const res = await f(url, { redirect: "manual", headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`chain view: HTTP ${res.status}`);
  const chain: any = await res.json();
  // Only a verified view of the configured network counts. A test network's coins have no value.
  if (chain?.verified !== true || chain.network_id !== env.QOIN_NETWORK_ID || !Number.isSafeInteger(chain.height) || !Array.isArray(chain.blocks)) {
    throw new Error("chain view is not the configured network");
  }
  const need = confirmations(env);
  const matches: QoinMatch[] = [];
  const used = new Set<string>();
  for (const b of chain.blocks) {
    const pay = b?.payment;
    if (!pay || pay.recipient !== env.QOIN_PAY_TO || typeof b.id !== "string" || !HEX64.test(b.id) || used.has(b.id)) continue;
    if (!Number.isSafeInteger(b.height) || chain.height - b.height < need) continue; // height counts blocks, so tip = height-1
    const atoms = parseQoin(pay.amount);
    const at = Number(b.time) * 1000;
    if (atoms === null || !Number.isSafeInteger(at)) continue;
    const inv = invoices.find((i) => i.atoms === atoms && at >= i.created - CLOCK_SKEW_MS && at <= i.expires + CLOCK_SKEW_MS && !matches.some((m) => m.invoiceId === i.id));
    if (!inv) continue;
    used.add(b.id);
    matches.push({ invoiceId: inv.id, userId, plan: inv.plan, blockId: b.id, at });
  }
  return { matches, waiting: invoices.length - matches.length };
}

/** Mark an invoice paid by one block. False if it was already settled, or that block already paid another invoice. */
export async function qoinMarkPaid(db: D1Like, m: QoinMatch): Promise<boolean> {
  try {
    const r = await db.prepare(`UPDATE qoin_invoices SET status='paid', block_id=? WHERE id=? AND status='open'`).bind(m.blockId, m.invoiceId).run();
    return r.meta.changes === 1;
  } catch { return false; }
}
