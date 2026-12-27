// Off-chain, public synthetic compute only. A signed receipt authenticates the
// submitting key, not model execution, hardware, mining or enclave attestation.
import type { D1Like } from "./billing.ts";
import { sha256Hex } from "./access.ts";

const NET = "OM-REHEARSAL";
const H64 = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{32}$/;
const H24 = /^[a-f0-9]{24}$/;
const MODEL = /^[A-Za-z0-9._:\/-]{1,100}$/;
const enc = new TextEncoder();
const MAX_WORKERS = 16;
const MAX_RESPONSE = 16_384;
const SAMPLE_MS = 60_000;
const STALE_MS = 24 * 60 * 60_000;
const MIN_INTERVAL_MS = 60_000;
const REFRESH_MS = 10 * 60_000;
const KEEP_PER_WORKER = 16;

export interface WorkerPin {
  origin: string;
  pubkey_hex: string;
  model_name: string;
  model_sha256: string;
}
export interface WorkerCandidate {
  id: string; origin: string; model: string; key: string;
  samples: number; passed: number; passRate: number;
  latencyMs: number | null; verifiedCharsPerSecond: number | null; reportedPiecesPerSecond: number | null; claimedTip: string | null; lastAt: number | null;
  score: number; busy: boolean; ready: boolean;
  privateStatus: "Unverified — disabled";
  nodeHealth: "unverified";
  proofLevel: "self_attested";
}
type Dict = Record<string, unknown>;
function obj(x: unknown): x is Dict { return !!x && typeof x === "object" && !Array.isArray(x); }
function str(x: unknown, pattern: RegExp): x is string { return typeof x === "string" && pattern.test(x); }
function int(x: unknown, min: number, max: number): x is number {
  return typeof x === "number" && Number.isSafeInteger(x) && x >= min && x <= max;
}
function exact(x: Dict, names: readonly string[]) {
  return Object.keys(x).length === names.length && names.every(k => Object.hasOwn(x, k));
}
function hex(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(s.match(/../g)!, v => parseInt(v, 16));
}
function bytesHex(x: Uint8Array) { return [...x].map(v => v.toString(16).padStart(2, "0")).join(""); }
async function keyID(pub: string) { return bytesHex(new Uint8Array(await crypto.subtle.digest("SHA-256", hex(pub)))).slice(0, 24); }

// Never use worker-supplied URLs for network access. Only operator-configured
// HTTPS DNS origins, no localhost, literal IP, credentials, port, path or query.
function publicOrigin(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 220) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.pathname !== "/" || u.search || u.hash) return null;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(u.hostname) ||
      /\.(?:local|localhost|internal|lan|home|test)$/.test(u.hostname)) return null;
    if (v !== u.origin && v !== u.origin + "/") return null;
    return u.origin;
  } catch { return null; }
}
export function workerPins(config: unknown): WorkerPin[] {
  if (typeof config !== "string" || config.length > 24_000) return [];
  try {
    const list: unknown = JSON.parse(config);
    if (!Array.isArray(list) || !list.length || list.length > MAX_WORKERS) return [];
    const pins: WorkerPin[] = [];
    for (const item of list) {
      if (!obj(item) || !exact(item, ["origin", "pubkey_hex", "model_name", "model_sha256"])) return [];
      const origin = publicOrigin(item.origin);
      if (!origin || !str(item.pubkey_hex, H64) || !str(item.model_name, MODEL) || !str(item.model_sha256, H64)) return [];
      if (pins.some(p => p.origin === origin || p.pubkey_hex === item.pubkey_hex)) return [];
      pins.push({ origin, pubkey_hex: item.pubkey_hex, model_name: item.model_name, model_sha256: item.model_sha256 });
    }
    return pins;
  } catch { return []; }
}

const MANIFEST = ["worker_id","pubkey_hex","endpoint","tier","model_name","model_sha256","network","node_tip","price_qoin_per_1k_tokens","issued_at","signature","kind","proof_level"];
const RECEIPT = ["receipt_id","worker_id","pubkey_hex","request_id","model_name","model_sha256","input_tokens","output_tokens","prompt_sha256","output_sha256","network","node_tip","timestamp","signature","kind","proof_level","count_method"];
// Python json.dumps(sort_keys=True,separators=(",",":")) emits a literal 0.0 for
// its default float price, which JSON.parse collapses to 0. Only allow zero
// rehearsal price; verify exactly the two legal encodings. All remaining
// fields are schema-checked ASCII strings, bounded integers, or null.
function canonical(x: Dict, zeroFloat = false) {
  return "{" + Object.keys(x).filter(k => k !== "signature").sort()
    .map(k => JSON.stringify(k) + ":" + (zeroFloat && k === "price_qoin_per_1k_tokens" ? "0.0" : JSON.stringify(x[k]))).join(",") + "}";
}
async function signed(x: Dict, pin: WorkerPin, manifest = false): Promise<boolean> {
  if (x.pubkey_hex !== pin.pubkey_hex || x.model_name !== pin.model_name || x.model_sha256 !== pin.model_sha256 ||
      x.network !== NET || x.proof_level !== "self_attested" || !str(x.worker_id, H24) ||
      !str(x.signature, /^[a-f0-9]{128}$/) || x.worker_id !== await keyID(pin.pubkey_hex)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hex(pin.pubkey_hex), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, hex(x.signature), enc.encode(canonical(x))) ||
      (manifest && await crypto.subtle.verify("Ed25519", key, hex(x.signature), enc.encode(canonical(x, true))));
  } catch { return false; }
}
const nowOlder = (lastAt: number, now: number) => now - lastAt >= REFRESH_MS;
function validTip(v: unknown): boolean { return v === null || str(v, H64); }
export async function verifyManifest(x: unknown, pin: WorkerPin, now: number): Promise<boolean> {
  if (!obj(x) || !exact(x, MANIFEST) || x.kind !== "frozen-worker-manifest-v1" || x.tier !== "public" ||
    x.price_qoin_per_1k_tokens !== 0 || !validTip(x.node_tip) ||
    !int(x.issued_at, Math.floor(now / 1000) - 120, Math.floor(now / 1000) + 30) ||
    typeof x.endpoint !== "string" || !(x.endpoint === pin.origin || /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(x.endpoint))) return false;
  return signed(x, pin, true);
}
export function samplePrompt(nonce: string): string {
  if (!NONCE.test(nonce)) throw new Error("invalid sample nonce");
  return "Repeat exactly the following string, without quotes or spaces:\n" + nonce;
}
export async function verifySample(x: unknown, pin: WorkerPin, nonce: string, started: number, finished: number): Promise<boolean> {
  if (!NONCE.test(nonce) || finished < started || finished - started > SAMPLE_MS ||
    !obj(x) || !exact(x, RECEIPT) || x.kind !== "frozen-inference-receipt-v1" ||
    x.count_method !== "estimated_input_chars_and_output_stream_pieces" ||
    !str(x.receipt_id, /^rcpt-[a-f0-9]{16}$/) || x.request_id !== nonce ||
    !validTip(x.node_tip) || x.input_tokens !== Math.floor(samplePrompt(nonce).length / 4) || !int(x.output_tokens, 1, 64) ||
    !int(x.timestamp, Math.floor(started / 1000) - 30, Math.floor(finished / 1000) + 30) ||
    x.prompt_sha256 !== await sha256Hex(samplePrompt(nonce)) ||
    x.output_sha256 !== await sha256Hex(nonce)) return false;
  return signed(x, pin);
}
type Row = { worker: string; nonce: string; started: number; finished: number | null; passed: number | null; latency_ms: number | null; reported_pieces: number | null; claimed_tip: string | null };
async function poolID(pin: WorkerPin) {
  // A changed pin or model is a new candidate, not inherited reputation.
  return sha256Hex(JSON.stringify([pin.origin, pin.pubkey_hex, pin.model_name, pin.model_sha256]));
}
async function ranked(db: D1Like, pins: WorkerPin[], now: number): Promise<WorkerCandidate[]> {
  const candidates: WorkerCandidate[] = [];
  for (const pin of pins) {
    const id = await poolID(pin);
    const rows = (await db.prepare("SELECT worker, nonce, started, finished, passed, latency_ms, reported_pieces, claimed_tip FROM frozen_worker_sample WHERE worker=? AND started>=? ORDER BY started DESC, nonce DESC LIMIT ?")
      .bind(id, now - STALE_MS, KEEP_PER_WORKER).all<Row>()).results;
    const completed = rows.filter(r => r.finished !== null || now - r.started > SAMPLE_MS * 2);
    const busy = rows.some(r => now - r.started < MIN_INTERVAL_MS || (r.finished === null && now - r.started <= SAMPLE_MS * 2));
    const passed = completed.filter(r => r.passed === 1);
    // Bayesian prior and an EWMA: latest observation receives most weight.
    // Speed derives from the gateway clock, not asserted token counts.
    let successEMA = 0.5, latencyEMA = 10_000;
    for (const r of completed.slice().reverse()) {
      const good = r.passed === 1 && r.latency_ms !== null;
      successEMA = 0.6 * successEMA + 0.4 * (good ? 1 : 0);
      latencyEMA = 0.6 * latencyEMA + 0.4 * (good ? Math.max(1, r.latency_ms!) : SAMPLE_MS);
    }
    const lastAt = completed[0]?.finished ?? completed[0]?.started ?? null;
    const measured = passed.length ? Math.round(passed.reduce((n,r)=>n+(r.latency_ms ?? 0),0)/passed.length) : null;
    const acceptedPieces = passed.filter(r=>r.reported_pieces !== null);
    const elapsedPieces = acceptedPieces.reduce((n,r)=>n+Math.max(1,r.latency_ms ?? 0),0);
    const reportedPiecesPerSecond = elapsedPieces ? Math.round(1000*acceptedPieces.reduce((n,r)=>n+r.reported_pieces!,0)/elapsedPieces) : null;
    const claimedTip = completed[0]?.passed === 1 ? completed[0]?.claimed_tip ?? null : null;
    const isReady = passed.length >= 3 && completed[0]?.passed === 1 && successEMA >= 0.65;
    candidates.push({
      id, origin: pin.origin, key: pin.pubkey_hex, model: pin.model_name, samples: completed.length, passed: passed.length,
      passRate: completed.length ? passed.length / completed.length : 0,
      latencyMs: measured, verifiedCharsPerSecond: measured !== null ? Math.round(32_000 / Math.max(1, measured)) : null, reportedPiecesPerSecond, claimedTip, lastAt,
      score: isReady ? Math.round(1000 * successEMA * 1000 / (1000 + latencyEMA)) : 0,
      busy, ready: isReady, privateStatus: "Unverified — disabled", nodeHealth: "unverified", proofLevel: "self_attested",
    });
  }
  return candidates.sort((a,b) => b.score - a.score || a.id.localeCompare(b.id));
}
export async function workerPool(db: D1Like, config: unknown, now = Date.now()) {
  const pins = workerPins(config);
  return { enabled: pins.length > 0, network: NET, privateStatus: "Unverified — disabled",
    trainingEnabled: false, candidates: await ranked(db, pins, now) };
}
// Bounded fetch: never forward account headers, vault or provider credentials.
// Origin is chosen before any fetch; a redirected manifest is not followed.
async function fetchJson(fetchImpl: typeof fetch, url: string, signal: AbortSignal, payload?: object): Promise<unknown> {
  const res = await fetchImpl(url, {
    method: payload ? "POST" : "GET", redirect: "manual", signal,
    headers: payload ? { "content-type": "application/json", accept: "application/json" } : { accept: "application/json" },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
  if (!res.ok || !res.body || !/^application\/json(?:;|$)/i.test(res.headers.get("content-type") ?? "")) {
    await res.body?.cancel().catch(() => {});
    throw new Error("invalid worker response");
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE) throw new Error("worker response too large");
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let off = 0;
    for (const c of chunks) { bytes.set(c, off); off += c.length; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally { await reader.cancel().catch(() => {}); }
}
export type ProbeResult = { status: "passed" | "failed"; worker: string; latencyMs: number; proofLevel: "self_attested" } | { status: "disabled" | "busy" };
export async function probeWorker(db: D1Like, config: unknown, fetchImpl: typeof fetch = fetch, clock = Date.now): Promise<ProbeResult> {
  const pins = workerPins(config);
  if (!pins.length) return { status: "disabled" };
  const started = clock();
  const pool = await ranked(db, pins, started);
  const eligible = pool.filter(c => !c.busy);
  // Explore under-sampled and stale candidates; refresh the oldest at least
  // every ten minutes when work is dispatched, even after the history is full.
  const cold = eligible.filter(c => c.samples < 3).sort((a,b) => a.samples-b.samples || (a.lastAt ?? 0)-(b.lastAt ?? 0));
  const oldest = eligible.slice().sort((a,b) => (a.lastAt ?? 0)-(b.lastAt ?? 0));
  const refresh = oldest.find(c => c.lastAt === null || nowOlder(c.lastAt, started));
  const choice = cold[0] ?? refresh ?? eligible.find(c => c.ready) ?? oldest[0];
  if (!choice) return { status: "busy" };
  // Atomic reservation shared across Worker instances. One probe globally
  // at a time and one per candidate/minute. Stale pending jobs are failures.
  const nonce = bytesHex(crypto.getRandomValues(new Uint8Array(16)));
  const claim = await db.prepare(`INSERT OR IGNORE INTO frozen_worker_sample(worker, nonce, started)
    SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM frozen_worker_sample
      WHERE (worker=? AND started>?) OR (finished IS NULL AND started>?))`)
    .bind(choice.id, nonce, started, choice.id, started - MIN_INTERVAL_MS, started - SAMPLE_MS * 2).run();
  if (claim.meta.changes !== 1) return { status: "busy" };
  const pin = pins.find(p => p.origin === choice.origin)!;
  let passed = false; let pieces: number | null = null; let claimedTip: string | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SAMPLE_MS);
  try {
    const manifest = await fetchJson(fetchImpl, pin.origin + "/v1/worker/manifest", controller.signal);
    if (await verifyManifest(manifest, pin, clock())) {
      const sample = await fetchJson(fetchImpl, pin.origin + "/v1/worker/sample", controller.signal, { nonce });
      passed = obj(sample) && exact(sample, ["receipt"]) && await verifySample(sample.receipt, pin, nonce, started, clock());
      if (passed && obj(sample) && obj(sample.receipt) && obj(manifest)) {
        pieces = sample.receipt.output_tokens as number;
        // Not sync verification. Only retain a consistent signed claim; a
        // changing/unknown tip doesn't affect inference or worker score.
        if (str(sample.receipt.node_tip, H64) && sample.receipt.node_tip === manifest.node_tip) claimedTip = sample.receipt.node_tip;
      }
    }
  } catch { /* no untrusted error, response content or identifying data logged */ }
  finally { clearTimeout(timer); }
  const finished = Math.max(started, clock());
  passed = passed && finished - started <= SAMPLE_MS;
  const elapsed = Math.min(2 * SAMPLE_MS, finished - started);
  await db.batch([
    db.prepare("UPDATE frozen_worker_sample SET finished=?, passed=?, latency_ms=?, reported_pieces=?, claimed_tip=? WHERE worker=? AND nonce=? AND finished IS NULL")
      .bind(finished, passed ? 1 : 0, elapsed, passed ? pieces : null, passed ? claimedTip : null, choice.id, nonce),
    db.prepare("DELETE FROM frozen_worker_sample WHERE started<?").bind(finished - STALE_MS),
    db.prepare("DELETE FROM frozen_worker_sample WHERE worker=? AND nonce NOT IN (SELECT nonce FROM frozen_worker_sample WHERE worker=? ORDER BY started DESC, nonce DESC LIMIT ?)")
      .bind(choice.id, choice.id, KEEP_PER_WORKER),
  ]);
  return { status: passed ? "passed" : "failed", worker: choice.id, latencyMs: elapsed, proofLevel: "self_attested" };
}

// Optional owner-configured scheduler; no cron is provisioned by this patch.
export async function scheduledWorkerProbe(db: D1Like, config: unknown, automatic: unknown, fetchImpl: typeof fetch = fetch) {
  if (automatic !== "yes") return { status: "disabled" } as const;
  return probeWorker(db, config, fetchImpl);
}
