import { sha256Hex } from "./access.ts";
import { DINO_MODEL, dinoGroqKey, dinoOwner, readLimited, saveCallNote, twilioForm, voiceReady, type DinoSettings } from "./dinolink.ts";
import { ask, type Turn } from "./providers.ts";
import { open, seal } from "./vault.ts";
import type { D1Like } from "./billing.ts";

type Settings = DinoSettings & { FINUX_VAULT?: string; OWNER_USER_IDS?: string; DB: D1Like };
type State = { phase: string; turns: number; expires: number; context: string | null };
const escape = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, " ")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const xml = (s: string) => new Response("<Response>" + s + "</Response>", {
  headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" }
});
const end = (s = "") => xml((s ? "<Say>" + escape(s) + "</Say>" : "") + "<Hangup/>");
const intro = (remote: boolean) => "Hi, this is DINO. I am here to help. This call may be recorded. " +
  "I'm an AI assistant. " + (remote
    ? "When lessons don't match, I send your question and recent Groq conversation to Groq. "
    : "I answer from local lessons. ") + "Say yes to continue, or goodbye to end.";

// Only an explicitly configured, exact, free-call announcement can authorize one digit.
// Never infer consent from arbitrary caller or model text, or attempt a second menu.
export function freeDigit(configured: string, heard: string) {
  const normalize = (s: string) => s.toLowerCase().replace(/[.,!?]/g, "").replace(/\s+/g, " ").trim();
  const digits = ["zero","one","two","three","four","five","six","seven","eight","nine"];
  const menu = normalize(heard);
  if (menu !== normalize(configured)) return null;
  const match = /^(?:this is a free call|there is no charge for this call) to accept (?:this |the )?call press (\w+)$/.exec(menu);
  if (!match) return null;
  const digit = match[1];
  return /^\d$/.test(digit) ? digit : digits.includes(digit) ? String(digits.indexOf(digit)) : null;
}

export async function dinoVoice(req: Request, env: Settings, now: number, transport: typeof fetch,
    lesson: (prompt: string) => Promise<string | null>) {
  const url = new URL(req.url), owner = dinoOwner(env), vault = env.FINUX_VAULT;
  const refuse = () => new Response(null, { status: 403 });
  if (req.method !== "POST" || !owner || !vault || !voiceReady(env) || url.protocol !== "https:" || url.search) return refuse();
  const raw = await readLimited(req).catch(() => null);
  const form = raw && await twilioForm(req, env, raw, env.DINO_VOICE_LINE!);
  if (!form || form.get("Direction") !== "inbound") return refuse();
  // Bind disclosure to this call. Enabling Groq mid-call cannot upgrade local consent.
  const key = env.DINO_VOICE_MODEL === "groq" ? dinoGroqKey(env) : null;
  const consent = key ? "consent-groq" : "consent";
  const from = form.get("From");
  const direct = !!env.DINO_DIRECT_FROM && from === env.DINO_DIRECT_FROM && from !== env.DINO_GTL_FROM;
  if (!direct && (!env.DINO_GTL_FROM || from !== env.DINO_GTL_FROM)) return refuse();
  const sid = form.get("CallSid") ?? "";
  if (!/^CA[0-9a-f]{32}$/i.test(sid)) return refuse();
  const hash = await sha256Hex(owner + "/" + from + "/" + sid);
  const step = url.pathname.slice("/api/dino/voice/".length);
  const db = env.DB;
  const next = crypto.randomUUID();
  const gather = (say: string, prefix = "") => xml(prefix +
    '<Gather input="speech" action="/api/dino/voice/' + next +
    '" method="POST" timeout="7" speechTimeout="2" actionOnEmptyResult="true">' +
    (say ? "<Say>" + escape(say) + "</Say>" : "") + "</Gather><Hangup/>");
  if (step === "status") {
    if (["completed","failed","canceled","busy","no-answer"].includes(form.get("CallStatus") ?? "")) {
      await db.prepare("UPDATE dino_calls SET step='ended',context=NULL WHERE call_hash=?").bind(hash).run();
    }
    return new Response(null, { status: 204 });
  }
  if (step === "incoming") {
    if (!direct && !freeDigit(env.DINO_GTL_FREE_MENU ?? "", env.DINO_GTL_FREE_MENU ?? "")) return xml("<Reject/>");
    await db.prepare("DELETE FROM dino_calls WHERE expires<?").bind(now).run();
    const started = await db.prepare("INSERT OR IGNORE INTO dino_calls(call_hash,step,phase,turns,expires) VALUES (?,?,?,0,?)")
      .bind(hash, next, direct ? consent : "menu", now + 300_000).run();
    return started.meta.changes ? gather(direct ? intro(!!key) : "") : end();
  }
  const state = await db.prepare(`UPDATE dino_calls SET step='used'
    WHERE call_hash=? AND step=? AND step!='used' AND expires>? RETURNING phase,turns,expires,context`)
    .bind(hash, step, now).first<State>();
  if (!state) return end();
  const text = (form.get("SpeechResult") ?? "").trim();
  const phrase = text.toLowerCase().replace(/[.!?,]/g, "").trim();
  const finish = async (line = "") => {
    await db.prepare("UPDATE dino_calls SET context=NULL WHERE call_hash=?").bind(hash).run();
    return end(line);
  };
  async function advance(phase: string, say: string, prefix = "", history: Turn[] = []) {
    const context = history.length ? await seal(vault!, owner!, hash, JSON.stringify(history.slice(-4))) : null;
    const advanced = await db.prepare("UPDATE dino_calls SET step=?,phase=?,turns=turns+1,context=? WHERE call_hash=? AND step='used'")
      .bind(next, phase, context, hash).run();
    return advanced.meta.changes ? gather(say, prefix) : end();
  }
  if (state.phase === "menu") {
    if (state.turns < 2 && /^(?:please hold|one moment please|please wait)$/.test(phrase)) {
      return advance("menu", "");
    }
    const digit = freeDigit(env.DINO_GTL_FREE_MENU ?? "", text);
    if (!digit || Number(form.get("Confidence") ?? 0) < 0.9 || !Number.isFinite(Number(form.get("Confidence")))) return finish();
    return advance(consent, intro(!!key), '<Play digits="' + digit + '"/><Pause length="2"/>');
  }
  if (!text || /^(?:stop|hang up|goodbye|bye|no thanks)$/.test(phrase)) return finish("Goodbye.");
  if (state.phase === "consent" || state.phase === "consent-groq") {
    if (!/^(yes|yes please|i agree)$/.test(phrase)) return finish("Goodbye.");
    return advance(state.phase === "consent-groq" ? "talk-groq" : "talk", "What would you like help with? You can also say, leave a message.");
  }
  if (state.phase === "note") {
    if (text.length > 2000) return finish("That message was too long. I couldn't save it.");
    try {
      await saveCallNote(env, owner, hash, text, now, transport, direct);
      return finish("I saved your message for the owner. Goodbye.");
    } catch { return finish("I could not confirm that your message was saved. Goodbye."); }
  }
  if (state.turns >= 10) return finish("That's our time for today. Goodbye.");
  if (/^(?:please )?(leave a message|take a message|message)$/.test(phrase))
    return advance("note", "Say a short message now. I'll save it in the owner's private inbox. Leave out private numbers.");
  if (/^(?:please )?(hold|hold on|one moment)$/.test(phrase))
    return advance(state.phase, "I'm here.", '<Pause length="5"/>', state.context ? JSON.parse(await open(vault, owner, hash, state.context)) : []);
  const history: Turn[] = state.context ? JSON.parse(await open(vault, owner, hash, state.context)) : [];
  let answer = "";
  try {
    const local = await lesson(text);
    // Never include lesson answers or locally matched questions in later remote requests.
    if (local) {
      const line = local.slice(0, 560);
      // Small talk often ends by asking something already.
      return advance(state.phase, line.endsWith("?") ? line : line + " What else can I help with?");
    }
    if (!key || state.phase !== "talk-groq")
      return advance("talk", "I don't have a lesson for that. Ask another question, say leave a message, or goodbye.");
    history.push({ role: "user", text: text.slice(0, 1200) });
    answer = (await ask("groq", key, {
      model: DINO_MODEL, history, connectors: [], maxOutputTokens: 512,
      system: "You are DINO, an AI phone assistant. Give a helpful, plain spoken answer in two short sentences. " +
        "You have no access to the owner, inbox, tools, accounts, or current news. Never claim to take actions. " +
        "Never request identifiers or passwords. No transactions, legal determinations, promises, or call transfers. " +
        "For saving during custody, distinguish ownership from permission to trade and suggest checking facility rules and written authorization."
    }, { fetchImpl: transport, retries: 0, timeoutMs: 5500 })).text.trim().slice(0, 560);
  } catch { /* Keep the call useful if the provider is unavailable. */ }
  if (!answer) return advance(state.phase, "My answer service is unavailable. Say leave a message, or goodbye.");
  history.push({ role: "assistant", text: answer });
  return advance(state.phase, answer + " What else can I help with?", "", history);
}
