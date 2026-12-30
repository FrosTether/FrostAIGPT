// LibreSky • one owner-authorized FrozenGPT model, with no access to chat history or tools.
import type { D1Like } from "./billing.ts";
import { ownerIds, type ProviderId } from "./plans.ts";
import { sha256Hex } from "./access.ts";
import { ask } from "./providers.ts";

const HOUR = 3600000;
export const BOX_PATH = "/v1/frostbox/chat/completions";
type Grant = { owner: string; provider: ProviderId; model: string; expires: number };
type Resolve = (id: string, provider: ProviderId) => Promise<string | null>;
type Json = (status: number, data: unknown) => Response;
const digest = (token: string) => sha256Hex("LibreSky/v1/" + token);

export async function settings(req: Request, db: D1Like, id: string, now: number, json: Json,
  resolve: Resolve, providers: ProviderId[], data: {provider?: unknown; model?: unknown}) {
  if (req.method === "DELETE") {
    await db.prepare("DELETE FROM libresky_grants WHERE owner=?").bind(id).run();
    return json(200, { revoked: true });
  }
  if (req.method === "GET") {
    const grant = await db.prepare("SELECT provider, model, expires FROM libresky_grants WHERE owner=? AND expires>?")
      .bind(id, now).first();
    return json(200, { grant });
  }
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  const p = data.provider as ProviderId, model = data.model;
  if (!providers.includes(p) || typeof model !== "string" || !/^[a-zA-Z0-9._:/-]{1,100}$/.test(model)) {
    return json(400, { error: "Choose a provider and a chat model." });
  }
  const key = await resolve(id, p);
  if (!key || model.includes(key)) return json(409, { error: "Connect this provider first." });
  const token = "ls_" + Array.from(crypto.getRandomValues(new Uint8Array(32)), x => x.toString(16).padStart(2,"0")).join("");
  const expires = now + 30 * 24 * HOUR;
  await db.prepare(`INSERT INTO libresky_grants(owner,digest,provider,model,expires,hour) VALUES(?,?,?,?,?,?)
    ON CONFLICT(owner) DO UPDATE SET digest=excluded.digest,provider=excluded.provider,
    model=excluded.model,expires=excluded.expires`)
    .bind(id, await digest(token), p, model, expires, Math.floor(now/HOUR)).run();
  return json(201, { token, expires });
}

export async function completion(req: Request, db: D1Like, env: {OWNER_USER_IDS?:string}, now: number,
  json: Json, resolve: Resolve, fetchImpl: typeof fetch = fetch) {
  if (req.method !== "POST") return json(405, {error:"POST required"});
  const token = /^Bearer (ls_[a-f0-9]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  const denied = () => json(401, {error:"Missing, revoked or expired chat key"});
  if (!token) return denied();
  const d = await digest(token);
  const g = await db.prepare(`SELECT owner,provider,model,expires FROM libresky_grants
    WHERE digest=? AND expires>? AND EXISTS(SELECT 1 FROM users WHERE id=owner AND status='active')`)
    .bind(d,now).first<Grant>();
  if (!g || !ownerIds(env).has(g.owner)) return denied();
  const bad = () => json(400, { error:"Send a single text question for frozengpt without streaming." });
  const n = Number(req.headers.get("content-length"));
  if (n > 32768) return bad();
  const raw = await req.text();
  if (raw.length > 32768 || raw.includes(token)) return bad();
  let data;
  try { data = JSON.parse(raw); } catch { return bad(); }
  const ms = data?.messages;
  if (data?.model !== "frozengpt" || data.stream || !Array.isArray(ms) || ms.length < 1 || ms.length > 2) return bad();
  if (ms.some((m,i) => m?.role !== (i === ms.length-1 ? "user":"system") ||
      typeof m.content !== "string" || !m.content.trim() || m.content.length > 4000)) return bad();
  const hour = Math.floor(now/HOUR);
  const claim = await db.prepare(`UPDATE libresky_grants SET used=CASE WHEN hour=? THEN used+1 ELSE 1 END,hour=?
    WHERE digest=? AND expires>? AND (hour<>? OR used<20)`).bind(hour,hour,d,now,hour).run();
  if (!claim.meta.changes) return json(429, {error:"Chat key limit reached or key changed"});
  const key = await resolve(g.owner,g.provider);
  if (!key) return json(503,{error:"Reconnect the selected provider"});
  try {
    const result = await ask(g.provider,key,{
      model:g.model, maxOutputTokens:350, history:[{role:"user",text:ms.at(-1).content}],
      system:ms.length===2 ? ms[0].content : "You are Salvador, a concise AI assistant."
    },{fetchImpl,retries:0,timeoutMs:40000});
    if (!result.text.trim() || result.text.includes(token)) throw new Error();
    return json(200,{id:"chatcmpl-"+crypto.randomUUID(),object:"chat.completion",created:Math.floor(now/1000),
      model:"frozengpt",choices:[{index:0,finish_reason:"stop",message:{role:"assistant",content:result.text}}]});
  } catch { return json(502,{error:"The selected provider could not answer."}); }
}
