import type { D1Like } from "./billing.ts";
import { ownerIds } from "./plans.ts";
import { sha256Hex } from "./access.ts";
import { open, seal } from "./vault.ts";

export interface DinoSettings {
  DINO_OWNER_ID?: string;
  DINO_BRIDGE_TOKEN?: string;
  DINO_INKBOX_SIGNING_KEY?: string;
  DINO_SENDERS?: string;
  DINO_TWILIO_SID?: string;
  DINO_TWILIO_TOKEN?: string;
  DINO_LINE?: string;
  DINO_VOICE_LINE?: string;
  DINO_GTL_FROM?: string;
  DINO_DIRECT_FROM?: string;
  DINO_GTL_FREE_MENU?: string;
  DINO_VOICE_MODEL?: string;
  DINO_GROQ_FREE_API_KEY?: string;
  DINO_GROQ_ENABLED?: string;
  DINO_VOICE_SHARE_LESSONS?: string;
  DINO_ALERT_TO?: string;
  DINO_ALERTS?: string;
}
type Config = DinoSettings & { DB: D1Like; OWNER_USER_IDS?: string; FINUX_VAULT?: string };
type Json = (code: number, data: unknown) => Response;
type RecordBody = Record<string, unknown>;
type Prompt = { source: string; text: string; slot?: number; alias?: string };
type Row = { id: number; event: string; sealed: string; created: number; done: number; alert: string };
const record = (v: unknown): RecordBody => v && typeof v === "object" && !Array.isArray(v) ? v as RecordBody : {};
const clean = (v: unknown, max: number) => typeof v === "string" && v.length <= max ? v.trim() : "";
const validPhone = (s?: string) => /^\+[1-9]\d{7,14}$/.test(s ?? "");
const utf8 = new TextEncoder();
const bridgeReady = (env: Config) => (env.DINO_BRIDGE_TOKEN?.length ?? 0) >= 32;
const twilio = (env: Config) => /^AC[\da-f]{32}$/i.test(env.DINO_TWILIO_SID ?? "") &&
  !!env.DINO_TWILIO_TOKEN;
const smsReady = (env: Config) => twilio(env) && validPhone(env.DINO_LINE);
const voiceReady = (env: Config) => twilio(env) && validPhone(env.DINO_VOICE_LINE) &&
  (validPhone(env.DINO_GTL_FROM) || validPhone(env.DINO_DIRECT_FROM)) && !!env.DINO_VOICE_MODEL;
// Do not inherit general account keys, host credits, or other providers.
export const dinoGroqKey = (env: DinoSettings) =>
  env.DINO_GROQ_ENABLED === "yes" ? env.DINO_GROQ_FREE_API_KEY?.trim() || null : null;
export const DINO_MODEL = "openai/gpt-oss-20b";
const canAlert = (env: Config) => env.DINO_ALERTS === "enabled" && smsReady(env) &&
  validPhone(env.DINO_ALERT_TO) && env.DINO_LINE !== env.DINO_ALERT_TO;
const senders = (env: Config) => (env.DINO_SENDERS ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);

export function dinoOwner(env: Config) {
  const owners = ownerIds(env);
  const id = env.DINO_OWNER_ID || (owners.size === 1 ? [...owners][0] : "");
  return id && owners.has(id) ? id : null;
}

async function verify(secret: string, hash: string, message: string, signature: Uint8Array<ArrayBuffer>) {
  const key = await crypto.subtle.importKey("raw", utf8.encode(secret), { name: "HMAC", hash }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, signature, utf8.encode(message));
}

function parsePrompt(obj: RecordBody, external: boolean): Prompt | null {
  const source = clean(obj.source, 20);
  const text = clean(obj.text, 2000);
  const alias = clean(obj.alias, 48);
  const slot = obj.slot;
  if (!text || !["GTL", "Grokbot", ...(external ? [] : ["Personal"])].includes(source)) return null;
  if (obj.alias !== undefined && !alias) return null;
  if (slot !== undefined && (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > 7)) return null;
  if (source === "Grokbot" && slot === undefined) return null;
  return { source, text, alias: alias || undefined, slot };
}

async function insert(env: Config, owner: string, eventId: string, prompt: Prompt, now: number) {
  const event = await sha256Hex(eventId);
  const ciphertext = await seal(env.FINUX_VAULT!, owner, "dino/" + event, JSON.stringify(prompt));
  return env.DB.prepare("INSERT INTO dino_inbox(owner,event,sealed,created) VALUES (?,?,?,?) ON CONFLICT(owner,event) DO NOTHING")
    .bind(owner, event, ciphertext, now);
}

// A failed alert must never trigger a second SMS on webhook retry.
async function notify(env: Config, owner: string, eventId: string, now: number, transport: typeof fetch) {
  if (!canAlert(env)) return;
  const event = await sha256Hex(eventId);
  const claim = await env.DB.prepare(`UPDATE dino_inbox SET alert='pending' WHERE owner=? AND event=? AND alert='off'
      AND NOT EXISTS (SELECT 1 FROM dino_inbox WHERE owner=? AND created>? AND alert!='off')`)
    .bind(owner, event, owner, now - 300_000).run();
  if (!claim.meta.changes) return;
  let status = "unknown";
  try {
    const sid = env.DINO_TWILIO_SID!;
    const res = await transport("https://api.twilio.com/2010-04-01/Accounts/" + sid + "/Messages.json", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(4000),
      headers: { Authorization: "Basic " + btoa(sid + ":" + env.DINO_TWILIO_TOKEN) },
      body: new URLSearchParams({ To: env.DINO_ALERT_TO!, From: env.DINO_LINE!,
        Body: "FrostBox has a new prompt. Open your private DinoLink inbox." }),
    });
    status = res.ok ? "accepted" : "failed";
  } catch { /* Timeout has an unknown outcome. Do not retry automatically. */ }
  await env.DB.prepare("UPDATE dino_inbox SET alert=? WHERE owner=? AND event=?").bind(status, owner, event).run();
}

export async function readLimited(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let raw = "", size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return raw + decoder.decode();
    size += chunk.value.length;
    if (size > 65536) { await reader.cancel(); return null; }
    raw += decoder.decode(chunk.value, { stream: true });
  }
}

export async function receiveDino(req: Request, env: Config, now: number, json: Json, transport: typeof fetch) {
  const owner = dinoOwner(env);
  const url = new URL(req.url);
  const reject = () => json(403, { error: "Unverified source." });
  if (req.method !== "POST" || url.protocol !== "https:" || url.search || !owner || !env.FINUX_VAULT) return reject();
  const raw = await readLimited(req).catch(() => null);
  if (raw === null) return json(413, { error: "Invalid or large body." });
  let id = "", sender = "", prompt: Prompt | null = null;
  const sms = url.pathname === "/api/dino/in/sms";
  const bridge = url.pathname === "/api/dino/in/bridge";
  if (sms) {
    const values = smsReady(env) && await twilioForm(req, env, raw, env.DINO_LINE!);
    if (!values) return reject();
    sender = values.get("From") ?? "";
    id = clean(values.get("MessageSid"), 128);
    prompt = { source: "SMS", text: clean(values.get("Body"), 2000) };
  } else {
    if (bridge) {
      const auth = req.headers.get("authorization") ?? "";
      if (!bridgeReady(env) || await sha256Hex(auth) !== await sha256Hex("Bearer " + env.DINO_BRIDGE_TOKEN)) return reject();
    } else if (url.pathname === "/api/dino/in/inkbox") {
      const secret = env.DINO_INKBOX_SIGNING_KEY?.replace(/^whsec_/, "");
      const signature = req.headers.get("x-inkbox-signature") ?? "";
      const rid = req.headers.get("x-inkbox-request-id");
      const ts = req.headers.get("x-inkbox-timestamp");
      const time = ts && /^\d{10}$/.test(ts) ? Number(ts) * 1000 : Date.parse(ts ?? "");
      if (!rid || !ts || !Number.isFinite(time) || Math.abs(time - now) > 300_000 || !secret ||
          !/^sha256=[a-f0-9]{64}$/.test(signature) ||
          !await verify(secret, "SHA-256", rid + "." + ts + "." + raw,
            Uint8Array.from(signature.slice(7).match(/../g)!, h => parseInt(h, 16)))) return reject();
    } else return reject();
    let obj: RecordBody;
    try { obj = record(JSON.parse(raw)); } catch { return json(400, { error: "Invalid JSON." }); }
    id = clean(obj.id, 128);
    if (bridge) prompt = parsePrompt(obj, true);
    else {
      const data = record(obj.data);
      const msg = record(obj.event_type === "text.received" ? data.text_message : data.message);
      if (msg.is_group || msg.direction === "outbound") return reject();
      switch (obj.event_type) {
        case "message.received":
          sender = clean(msg.from_address, 254);
          prompt = { source: "Inkbox mail", text: clean(msg.body_truncated ? msg.subject : msg.body || msg.subject, 2000) };
          break;
        case "imessage.received":
          sender = clean(msg.sender_number || msg.remote_number, 254);
          prompt = { source: "iMessage", text: clean(msg.content, 2000) };
          break;
        case "text.received":
          sender = clean(msg.sender_phone_number || msg.remote_phone_number, 32);
          prompt = { source: "Inkbox SMS", text: clean(msg.text, 2000) };
          break;
        default: return reject();
      }
    }
  }
  if (!bridge && !senders(env).includes(sender.toLowerCase())) return reject();
  if (!id || !prompt?.text) return json(422, { error: "Missing event ID, prompt or valid slot." });
  const event = url.pathname + "/" + id;
  const result = await (await insert(env, owner, event, prompt, now)).run();
  if (result.meta.changes && sender !== env.DINO_ALERT_TO) await notify(env, owner, event, now, transport);
  return sms ? new Response("<Response/>", { headers: { "content-type": "text/xml" } }) : json(200, { received: true });
}

export async function dinoInbox(req: Request, env: Config, userId: string, now: number, json: Json,
    draft: (prompt: string, allowGroq: boolean) => Promise<{ text: string; provider: string } | null>) {
  if (userId !== dinoOwner(env)) return json(403, { error: "Private inbox. Use the configured owner's sound key." });
  const vault = env.FINUX_VAULT;
  if (!vault) return json(503, { error: "The Finux vault is unavailable." });
  const url = new URL(req.url), owner = userId, db = env.DB;
  const reveal = async (r: Row): Promise<Prompt> => JSON.parse(await open(vault, owner, "dino/" + r.event, r.sealed));
  if (req.method === "GET" && url.pathname === "/api/dino/inbox") {
    const before = Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER;
    const done = url.searchParams.get("done") === "1" ? 1 : 0;
    const rows = await db.prepare(`SELECT id,event,sealed,created,done,alert FROM dino_inbox
      WHERE owner=? AND done=? AND sealed IS NOT NULL AND id<? ORDER BY id DESC LIMIT 31`).bind(owner, done, before).all<Row>();
    const items = await Promise.all(rows.results.slice(0, 30).map(async r =>
      ({ id: r.id, created: r.created, done: r.done, alert: r.alert, ...await reveal(r) })));
    return json(200, { items, more: rows.results.length > 30, channels: {
      voice: voiceReady(env), menu: !!env.DINO_GTL_FREE_MENU, inkbox: !!env.DINO_INKBOX_SIGNING_KEY && !!senders(env).length,
      sms: smsReady(env) && !!senders(env).length, bridge: bridgeReady(env), alerts: canAlert(env),
      groq: !!dinoGroqKey(env),
    } });
  }
  if (req.method !== "POST") return json(405, { error: "Unsupported method." });
  if (url.pathname === "/api/dino/import") {
    let entries: unknown;
    try { entries = JSON.parse(await readLimited(req) ?? ""); } catch { return json(400, { error: "Invalid JSON or import over 64 KiB." }); }
    if (!Array.isArray(entries) || !entries.length || entries.length > 7)
      return json(400, { error: "Import one to seven prompts at a time." });
    const writes = [];
    for (const item of entries) {
      const row = record(item), prompt = parsePrompt(row, false), id = clean(row.id, 128);
      if (!prompt || !id) return json(422, { error: "Check each source, ID, alias, prompt and Grokbot slot (1–7)." });
      writes.push(await insert(env, owner, "manual/" + prompt.source + "/" + id, prompt, now));
    }
    const results = await db.batch(writes);
    return json(200, { added: results.reduce((total, r) => total + r.meta.changes, 0) });
  }
  const match = /^\/api\/dino\/(\d{1,15})\/(done|restore|clear|draft)$/.exec(url.pathname);
  if (!match) return json(404, { error: "Unknown action." });
  const id = Number(match[1]), action = match[2];
  const gone = () => json(404, { error: "This prompt is no longer available." });
  if (action === "draft") {
    const row = await db.prepare("SELECT event,sealed FROM dino_inbox WHERE id=? AND owner=? AND sealed IS NOT NULL")
      .bind(id, owner).first<Row>();
    if (!row) return gone();
    try {
      const options = record(JSON.parse(await readLimited(req) || "{}"));
      const allowGroq = options.allowGroq === true && !!dinoGroqKey(env);
      const result = await draft((await reveal(row)).text, allowGroq);
      if (result?.text.trim()) return json(200, result);
      if (!allowGroq) return json(200, { text: null, canAskGroq: !!dinoGroqKey(env) });
    } catch { /* Do not expose upstream errors. */ }
    return json(503, { error: "DINO could not draft an answer. No other model was tried." });
  }
  const update = action === "clear" ? "sealed=NULL" : action === "done" ? "done=1" : "done=0";
  const result = await db.prepare("UPDATE dino_inbox SET " + update + " WHERE id=? AND owner=? AND sealed IS NOT NULL")
    .bind(id, owner).run();
  return result.meta.changes ? json(200, { ok: true }) : gone();
}

export async function twilioForm(req: Request, env: Config, raw: string, line: string) {
    const sig = req.headers.get("x-twilio-signature") ?? "";
    if (!twilio(env) || !/^[A-Za-z0-9+/]{27}=$/.test(sig) ||
        !req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return null;
    const values = new URLSearchParams(raw);
    const keys = [...values.keys()].sort();
    if (new Set(keys).size !== keys.length) return null;
    const signed = req.url + keys.map(k => k + values.get(k)).join("");
    if (!await verify(env.DINO_TWILIO_TOKEN!, "SHA-1", signed, Uint8Array.from(atob(sig), c => c.charCodeAt(0))) ||
        values.get("AccountSid") !== env.DINO_TWILIO_SID || values.get("To") !== line) return null;
    return values;
}

export async function saveCallNote(env: Config, owner: string, id: string, text: string, now: number, transport: typeof fetch, direct: boolean) {
  const event = "voice/" + id;
  const result = await (await insert(env, owner, event, { source: direct ? "Voice" : "GTL voice", text }, now)).run();
  if (result.meta.changes) await notify(env, owner, event, now, transport);
}
export { voiceReady };
