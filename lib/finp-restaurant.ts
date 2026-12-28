// FINP's first Cookie ordering lane: explicit menu import, reviewed order envelopes,
// and bounded sandbox delivery observations. No provider dispatch or payment code.
import type { D1Like } from "./billing.ts";

export type MenuItem = { id: string; name: string; aliases: string[]; priceCents: number; active: boolean; requiresModifiers: boolean };
export type Menu = { locationId: string; locationName: string; items: MenuItem[] };
export type Snapshot = Menu & { revision: string; importedAt: number };
export type Line = { id: string; name: string; quantity: number; priceCents: number };
export type Ticket = { id: string; revision: string; locationId: string; currency: "USD"; lines: Line[]; subtotalCents: number; created: number; expires: number; confirmed: number | null };
type MenuRow = { revision: string; menu: string; imported_at: number };
type TicketRow = { id: string; revision: string; location_id: string; lines: string; subtotal_cents: number; created: number; expires: number; confirmed: number | null };
type AnyRecord = Record<string, unknown>;
const record = (v: unknown): AnyRecord | null => v && typeof v === "object" && !Array.isArray(v) ? v as AnyRecord : null;
const validId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_.:-]{1,100}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const norm = (v: string) => v.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
const safeLabel = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 80 && /^[\p{L}\p{N}][\p{L}\p{N} .'’&-]*$/u.test(v) && v === v.trim();
const quantity: Record<string, number> = { one:1, a:1, an:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12 };
const noLooseIntent = /\b(?:no|not|without|except|hold|extra|allergy|allergies|allergic|substitute|instead|remove|cancel|don't|never|free)\b/i;
const DRAFT_MS = 10 * 60_000;

export function validateMenu(input: unknown): Menu | null {
  const v = record(input);
  if (!v || !validId(v.locationId) || !safeLabel(v.locationName) || !Array.isArray(v.items) || !v.items.length || v.items.length > 100) return null;
  const ids = new Set<string>();
  const items: MenuItem[] = [];
  for (const input of v.items) {
    const x = record(input);
    if (!x || !validId(x.id) || ids.has(x.id) || !safeLabel(x.name) || !Array.isArray(x.aliases) || x.aliases.length > 12 ||
        !Number.isSafeInteger(x.priceCents) || (x.priceCents as number) < 0 || (x.priceCents as number) > 100_000 ||
        typeof x.active !== "boolean" || typeof x.requiresModifiers !== "boolean" || !x.aliases.every(safeLabel)) return null;
    ids.add(x.id);
    items.push({ id:x.id, name:x.name, aliases:[...new Set(x.aliases as string[])], priceCents:x.priceCents as number, active:x.active, requiresModifiers:x.requiresModifiers });
  }
  return { locationId:v.locationId, locationName:v.locationName, items };
}

// Constrained language, deliberately not free-form AI. No partial acceptance: unknown or
// ambiguous item, custom modifier, quantity overflow or rejected intent rejects the entire order.
export function parseOrder(menu: Menu, transcript: unknown): Line[] | null {
  if (typeof transcript !== "string" || transcript.length > 500 || !transcript.trim()) return null;
  let text = norm(transcript).replace(/[.!?]$/, "").trim();
  if (noLooseIntent.test(text)) return null;
  text = text.replace(/^(?:i(?:'d| would) like|i want|can i (?:have|get)|please give me|give me|please) /, "").replace(/ please$/, "");
  if (/[^\p{L}\p{N}\s.,;'’&-]/u.test(text)) return null;
  const segments = text.split(/\s*,\s*(?:and\s+)?|\s*;\s*|\s+and\s+/);
  if (!segments.length || segments.length > 12 || segments.some((s) => !s)) return null;
  const totals = new Map<string, Line>();
  let count = 0;
  for (const seg of segments) {
    let amount = 1, name = seg;
    const m = seg.match(/^(\d+|one|a|an|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(.+)$/);
    if (m) { amount = /^\d+$/.test(m[1]) ? Number(m[1]) : quantity[m[1]]; name = m[2]; }
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 12 || (count += amount) > 24) return null;
    // Ambiguities include sold-out items: don't silently substitute a different SKU.
    const matches = menu.items.filter((item) => [item.name, ...item.aliases].some((s) => norm(s) === name));
    if (matches.length !== 1 || (!matches[0].active || matches[0].requiresModifiers)) return null;
    const item = matches[0], existing = totals.get(item.id);
    if ((existing?.quantity ?? 0) + amount > 12) return null;
    totals.set(item.id, { id:item.id, name:item.name, quantity:(existing?.quantity ?? 0)+amount, priceCents:item.priceCents });
  }
  return [...totals.values()];
}
const toTicket = (r: TicketRow): Ticket => ({
  id:r.id, revision:r.revision, locationId:r.location_id, currency:"USD", lines:JSON.parse(r.lines) as Line[],
  subtotalCents:r.subtotal_cents, created:r.created, expires:r.expires, confirmed:r.confirmed
});
const response = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: {
  "content-type":"application/json", "cache-control":"no-store", "x-content-type-options":"nosniff",
  "referrer-policy":"no-referrer", "x-frame-options":"DENY", "strict-transport-security":"max-age=31536000"
}});
const error = (status: number, reason: string) => response(status, {error:reason});

// Apply the cap while reading, not after buffering an arbitrary body.
async function bounded(req: Request, max = 65536): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = req.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > max)) return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  const output = new Uint8Array(max);
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return output.slice(0, size);
      if (size + value.length > max) { await reader.cancel(); return null; }
      output.set(value, size); size += value.length;
    }
  } catch { return null; } finally { reader.releaseLock(); }
}
function decodeJSON(bytes: Uint8Array | null): AnyRecord | null {
  try { return bytes ? record(JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes))) : null; }
  catch { return null; }
}
const payload = async (req: Request, max?: number) => decodeJSON(await bounded(req, max));
const menuFor = (db: D1Like, owner: string) => db.prepare("SELECT revision, menu, imported_at FROM finp_menus WHERE owner=?").bind(owner).first<MenuRow>();
const TICKET_FIELDS = "id, revision, location_id, lines, subtotal_cents, created, expires, confirmed";
const ticketFor = (db: D1Like, owner: string, id: string) => db.prepare("SELECT "+TICKET_FIELDS+" FROM finp_tickets WHERE owner=? AND id=?").bind(owner,id).first<TicketRow>();
export type FinpEnv = { FINP_SANDBOX_WEBHOOKS?: unknown; FINP_WEBHOOK_OWNER?: unknown; FINP_DD_BASIC_AUTH?: unknown; FINP_UBER_SIGNING_KEY?: unknown };
type DeliveryProvider = "doordash" | "uber";
const provider = (p: unknown): p is DeliveryProvider => p === "doordash" || p === "uber";
const webhookProviders = (env:FinpEnv,owner:string):DeliveryProvider[] => {
  if(env.FINP_SANDBOX_WEBHOOKS!=="yes" || env.FINP_WEBHOOK_OWNER!==owner) return [];
  return (["doordash","uber"] as const).filter(p=>{
    const secret=p==="doordash"?env.FINP_DD_BASIC_AUTH:env.FINP_UBER_SIGNING_KEY;
    return typeof secret==="string" && secret.length>=24 && secret.length<=512 && (p!=="doordash" || secret.startsWith("Basic "));
  });
};

export async function handleFinp(req: Request, db: D1Like, owner: string, env: FinpEnv, now: number): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (req.method === "GET" && path === "/api/cookie/finp") {
    const mr = await menuFor(db, owner);
    const tickets = await db.prepare("SELECT "+TICKET_FIELDS+" FROM finp_tickets WHERE owner=? AND (confirmed IS NOT NULL OR expires>?) ORDER BY created DESC LIMIT 30").bind(owner,now).all<TicketRow>();
    const links = await db.prepare("SELECT l.ticket_id, l.provider, l.delivery_id, e.event_name, e.happened FROM finp_delivery_links l LEFT JOIN finp_delivery_events e ON e.provider=l.provider AND e.delivery_id=l.delivery_id WHERE l.owner=? ORDER BY e.happened DESC, e.event_id DESC, l.provider, l.delivery_id LIMIT 100").bind(owner).all();
    return response(200, {
      menu: mr ? {...JSON.parse(mr.menu), revision:mr.revision, importedAt:mr.imported_at} : null, tickets:tickets.results.map(toTicket),
      tracking:links.results, webhooks:webhookProviders(env,owner).length>0, webhookProviders:webhookProviders(env,owner),
      dispatchEnabled:false
    });
  }
  if (req.method === "POST" && path === "/api/cookie/finp/menu") {
    const b = await payload(req);
    const menu = validateMenu(b?.menu);
    if (!b || !menu || !(b.expectedRevision === null || uuid(b.expectedRevision))) return error(400,"Import a valid menu with location, item IDs, aliases, availability, required-modifier flags and integer USD cents.");
    const revision = crypto.randomUUID();
    const update = b.expectedRevision === null
      ? await db.prepare("INSERT OR IGNORE INTO finp_menus (owner, revision, menu, imported_at) VALUES (?,?,?,?)").bind(owner,revision,JSON.stringify(menu),now).run()
      : await db.prepare("UPDATE finp_menus SET revision=?, menu=?, imported_at=? WHERE owner=? AND revision=?").bind(revision,JSON.stringify(menu),now,owner,b.expectedRevision).run();
    if (update.meta.changes !== 1) return error(409,"The restaurant menu changed. Reload before editing.");
    return response(200,{menu:{...menu,revision,importedAt:now}});
  }
  if (req.method === "POST" && path === "/api/cookie/finp/draft") {
    const b = await payload(req, 4096);
    if (!b || !uuid(b.revision)) return error(400,"Load the current menu before drafting.");
    const mr = await menuFor(db, owner);
    if (!mr || mr.revision !== b.revision || mr.imported_at <= now-86400000) return error(409,"The restaurant menu changed or expired. Reimport it.");
    const menu = JSON.parse(mr.menu) as Menu;
    const lines = parseOrder(menu, b.transcript);
    if (!lines) return error(422,"Order not understood exactly. Use listed items and quantities only; handle modifications, sold-out items and allergies with a person.");
    const subtotal = lines.reduce((sum,x) => sum+x.priceCents*x.quantity,0);
    const id=crypto.randomUUID();
    // No transcript or customer details is stored. Bound repeated draft writes.
    await db.prepare("DELETE FROM finp_tickets WHERE owner=? AND confirmed IS NULL AND expires<=?").bind(owner,now).run();
    const saved = await db.prepare("INSERT INTO finp_tickets (id,owner,revision,location_id,lines,subtotal_cents,created,expires) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM finp_menus WHERE owner=? AND revision=?) AND (SELECT COUNT(*) FROM finp_tickets WHERE owner=?)<1000 AND (SELECT COUNT(*) FROM finp_tickets WHERE owner=? AND confirmed IS NULL)<25")
      .bind(id,owner,mr.revision,menu.locationId,JSON.stringify(lines),subtotal,now,now+DRAFT_MS,owner,mr.revision,owner,owner).run();
    if (saved.meta.changes !== 1) return error(409,"Menu changed or ticket limit reached. Reload.");
    return response(201,{ticket:toTicket((await ticketFor(db,owner,id))!)});
  }
  if (req.method === "POST" && path === "/api/cookie/finp/confirm") {
    const b=await payload(req, 4096);
    if (!b || !uuid(b.id) || !uuid(b.revision) || !Number.isSafeInteger(b.subtotalCents) || b.confirm !== "reviewed-local-only") return error(400,"Review the exact menu, items and subtotal before confirming locally.");
    const ticket=await ticketFor(db,owner,b.id);
    if (!ticket) return error(404,"Ticket not found.");
    if (ticket.revision!==b.revision || ticket.subtotal_cents!==b.subtotalCents) return error(409,"Reviewed order details differ.");
    if (ticket.confirmed === null) {
      // Single atomic transition; concurrent clicks cannot create two confirmations.
      await db.prepare("UPDATE finp_tickets SET confirmed=? WHERE owner=? AND id=? AND revision=? AND subtotal_cents=? AND confirmed IS NULL AND expires>? AND EXISTS (SELECT 1 FROM finp_menus WHERE owner=? AND revision=? AND imported_at>?)")
        .bind(now,owner,b.id,b.revision,b.subtotalCents,now,owner,b.revision,now-86400000).run();
    }
    const checked=await ticketFor(db,owner,b.id);
    if (!checked || checked.confirmed === null) return error(409,"This draft expired or the restaurant menu changed. Create a new draft.");
    // Distinguish a local reviewed record from a real POS order.
    return response(200,{ticket:toTicket(checked),dispatchEnabled:false,envelope:{schema:"finp.reviewed-order.v1",state:"reviewed_not_submitted",...toTicket(checked)}});
  }
  if (req.method === "POST" && path === "/api/cookie/finp/link") {
    if (env.FINP_SANDBOX_WEBHOOKS !== "yes" || env.FINP_WEBHOOK_OWNER !== owner) return error(403,"Sandbox delivery tracking has not been configured for this operator.");
    const b=await payload(req,4096);
    if (!b || !uuid(b.id) || !provider(b.provider) || !validId(b.deliveryId)) return error(400,"Use a confirmed ticket and provider sandbox delivery ID.");
    if(!webhookProviders(env,owner).includes(b.provider)) return error(403,"This sandbox provider is not configured.");
    const t=await ticketFor(db,owner,b.id);
    if (!t || t.confirmed===null) return error(404,"Confirmed local ticket not found.");
    // Manual sandbox correlation only. Never creates a delivery, and can't reassign one.
    const saved=await db.prepare("INSERT OR IGNORE INTO finp_delivery_links (provider,delivery_id,owner,ticket_id) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM finp_delivery_links WHERE owner=?)<1000")
      .bind(b.provider,b.deliveryId,owner,b.id,owner).run();
    if (saved.meta.changes!==1) return error(409,"Delivery already linked or link limit reached.");
    return response(200,{ok:true});
  }
  return error(404,"Not found.");
}

const ddEvents = new Set(["DASHER_CONFIRMED","DASHER_CONFIRMED_PICKUP_ARRIVAL","DASHER_PICKED_UP","DASHER_CONFIRMED_DROPOFF_ARRIVAL","DASHER_DROPPED_OFF","DELIVERY_CANCELLED","DELIVERY_RETURN_INITIALIZED","DASHER_CONFIRMED_RETURN_ARRIVAL","DELIVERY_RETURNED","DELIVERY_BATCHED"]);
const uberStatuses = new Set(["pending","pickup","pickup_complete","dropoff","delivered","canceled","returned","shopping_completed"]);
const encoder=new TextEncoder();
async function sha(data: Uint8Array<ArrayBuffer>) { return new Uint8Array(await crypto.subtle.digest("SHA-256",data)); }
const hex=(data:Uint8Array)=>Array.from(data,x=>x.toString(16).padStart(2,"0")).join("");
async function sameSecret(a:string,b:string) { const [x,y]=await Promise.all([sha(encoder.encode(a)),sha(encoder.encode(b))]); let d=0; for(let i=0;i<x.length;i++) d|=x[i]^y[i]; return d===0; }
async function validUber(key:string,raw:Uint8Array<ArrayBuffer>,signature:string) {
  if(!/^[0-9a-f]{64}$/i.test(signature)) return false;
  const mac=await crypto.subtle.importKey("raw",encoder.encode(key),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  const bytes=Uint8Array.from(signature.match(/../g)!,x=>parseInt(x,16));
  return crypto.subtle.verify("HMAC",mac,bytes,raw);
}

// Separate unauthenticated-session endpoint: authenticate provider first, accept only
// configured sandbox, explicitly linked IDs; store a status observation, never an order.
export async function handleFinpWebhook(req:Request, db:D1Like, env:FinpEnv, ownerAllowed:boolean, now:number):Promise<Response>{
  const url=new URL(req.url), p=url.pathname.split("/").at(-1);
  const owner=env.FINP_WEBHOOK_OWNER;
  if(req.method!=="POST" || url.protocol!=="https:" || !provider(p) || env.FINP_SANDBOX_WEBHOOKS!=="yes" || typeof owner!=="string" || !ownerAllowed) return error(404,"Not found.");
  const secret=p==="doordash"?env.FINP_DD_BASIC_AUTH:env.FINP_UBER_SIGNING_KEY;
  if(typeof secret!=="string" || secret.length<24 || secret.length>512) return error(404,"Not found.");
  if(p==="doordash" && (!secret.startsWith("Basic ") || !(await sameSecret(req.headers.get("authorization")??"",secret)))) return error(401,"Unauthorized.");
  const raw=await bounded(req);
  if(!raw) return error(413,"Payload too large or missing.");
  if(p==="uber" && !(await validUber(secret,raw,req.headers.get("x-uber-signature")??""))) return error(401,"Unauthorized.");
  const b=decodeJSON(raw);
  if(!b) return error(400,"Invalid JSON.");
  let delivery:unknown, event:unknown, eventId:unknown, happened:unknown;
  if(p==="doordash"){
    delivery=b.external_delivery_id; event=b.event_name; happened=b.created_at;
    if(typeof event!=="string" || !ddEvents.has(event)) return response(200,{ignored:true});
    if(typeof happened!=="string") return error(400,"Invalid event.");
    if(b.live_mode===true) return error(403,"Sandbox events only.");
  }else{
    if(b.kind!=="event.delivery_status") return response(200,{ignored:true});
    if(b.live_mode!==false) return error(403,"Sandbox events only.");
    delivery=b.delivery_id; event=b.status; happened=b.created; eventId=b.id;
    if(typeof event!=="string" || !uberStatuses.has(event)) return response(200,{ignored:true});
  }
  if(!validId(delivery)||typeof event!=="string"||typeof happened!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(happened)) return error(400,"Invalid event.");
  const timestamp=Date.parse(happened);
  if(!Number.isSafeInteger(timestamp)||timestamp>now+300000||timestamp<now-7*86400000) return error(400,"Invalid event timestamp.");
  if(p==="doordash") eventId=hex(await sha(encoder.encode(JSON.stringify([delivery,event,timestamp]))));
  if(!validId(eventId)) return error(400,"Invalid event ID.");
  await db.prepare("INSERT OR IGNORE INTO finp_delivery_events (provider,event_id,delivery_id,event_name,happened) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM finp_delivery_links WHERE provider=? AND delivery_id=? AND owner=?) AND (SELECT COUNT(*) FROM finp_delivery_events WHERE provider=? AND delivery_id=?)<100")
    .bind(p,eventId,delivery,event,timestamp,p,delivery,owner,p,delivery).run();
  // Unknown IDs, duplicates and capped histories all return a non-disclosing acknowledgement.
  return response(200,{ok:true});
}
