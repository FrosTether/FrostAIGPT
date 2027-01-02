import { virgoChoices } from "./virgo.ts";
import { analyse, describe, readWav, type Report } from "./frost-noise.ts";
import {check,recommend} from "./waiv-route.ts";
import { GEMINI_REVIEWER, reviewAdmins, teamReviewers } from "../../lib/review.ts";
import { cardSvg, cardPng, type Card } from "./member-card.ts";
// Finux browser app. All sound-key cryptography runs here, on the device.
import { cleanKey, detectProvider, KEY_GUIDE } from "../../lib/keyhelp.ts";
import { createSoundKey, openSoundKey, soundKeyFilename, challengeMessage, sign, b64, SoundKeyError, type Identity } from "../../lib/fotr.ts";
import { ADMIN_ORIGIN, VIRGO_ORIGIN, isPortalHost, isFrostItHost } from "../../lib/portal.ts";
import { FI_MODEL, FI_ROOT } from "../../lib/fi.ts";

type ProviderId = "openai" | "anthropic" | "xai" | "gemini" | "meta" | "groq" | "deepseek" | "github" | "mistral";
const PROVIDERS: { id: ProviderId; label: string; color: string }[] = [
  { id: "anthropic", label: "Claude", color: "var(--anthropic)" },
  { id: "openai", label: "GPT", color: "var(--openai)" },
  { id: "xai", label: "Grok", color: "var(--xai)" },
  { id: "gemini", label: "Gemini", color: "var(--gemini)" },
  { id: "meta", label: "Muse", color: "var(--meta)" },
  { id: "groq", label: "Groq", color: "var(--groq)" },
  { id: "deepseek", label: "DeepSeek", color: "var(--deepseek)" },
  { id: "github", label: "Copilot", color: "var(--github)" },
  { id: "mistral", label: "Mistral", color: "var(--mistral)" },
];
const LABEL_COLOR: Record<string, string> = { ...Object.fromEntries(PROVIDERS.map((p) => [p.label, p.color])), FrostWAIV: "var(--waiv)", "Frozen AI": "#0b6fa8" };
/** Frozen AI's merged answer: the question's final word, built from the other AIs' answers. */
const isFrozenLabel = (label: string) => label.split(" · ")[0] === "Frozen AI";
// FrostWAIV, Jacob's own model, is the sixth AI: it answers from the owner's lesson pack, free.
let waivOn = localStorage.getItem("fz_waiv") !== "0";
let waivLessons = 0;
const waivActive = () => waivOn && waivLessons > 0;
async function loadWaiv() { try { waivLessons = (await api<{ lessons: number }>("/api/waiv")).lessons; } catch { /* keep 0 */ } }
let adminIds: ProviderId[] = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem("fz_admins") ?? "null");
    const ids = reviewAdmins(saved);
    if (Array.isArray(saved) && saved.includes("openai")) {
      try { localStorage.setItem("fz_admins", JSON.stringify(ids)); } catch { /* keep in memory */ }
    }
    return ids;
  } catch { return reviewAdmins(null); }
})();
const isAdminLabel = (label: string) => PROVIDERS.some((p) => p.label === label.split(" · ")[0] && adminIds.includes(p.id));
const adminNames = () => PROVIDERS.filter((p) => adminIds.includes(p.id)).map((p) => p.id === "gemini" ? GEMINI_REVIEWER : p.label).join(" and ") || "all eligible reviewers";
function adminTag(p: { id: ProviderId }) {
  if (p.id === "openai") return null;
  const on = adminIds.includes(p.id);
  const b = h("button", { type: "button", className: "admin-toggle" + (on ? " on" : ""), "aria-pressed": String(on), title: on ? "Admin: gives the final word. Tap to remove." : "Make this AI an admin" }, on ? "admin" : "+ admin");
  b.onclick = (e) => {
    e.preventDefault(); e.stopPropagation();
    adminIds = on ? adminIds.filter((x) => x !== p.id) : [...adminIds, p.id];
    localStorage.setItem("fz_admins", JSON.stringify(adminIds));
    modelSheet();
  };
  return b;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string | null | false | undefined)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) (el as any)[k] = v;
    else if (k === "style") el.style.cssText = v;
    else if (k in el && k !== "list") (el as any)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids) if (c != null && c !== false) el.append(c);
  return el;
}

function toast(msg: string, bad = false) {
  const t = $("toast");
  const dialog = $<HTMLDialogElement>("modal");
  (dialog.open ? dialog : document.body).append(t);
  t.textContent = msg;
  t.className = bad ? "err" : "";
  t.style.display = "block";
  clearTimeout((toast as any).t);
  (toast as any).t = setTimeout(() => (t.style.display = "none"), 5000);
}

class ApiError extends Error { status: number; code?: string; constructor(s: number, m: string, c?: string) { super(m); this.status = s; this.code = c; } }
async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const admin = path.startsWith("/api/admin/");
  const res = await fetch(path, {
    redirect: admin ? "manual" : "follow",
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: { "x-finux": "build", ...(me ? { "x-frozen-account": me.user.id } : {}), ...(opts.body ? { "content-type": "application/json" } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  if (admin && (res.type === "opaqueredirect" || res.headers.get("content-type")?.includes("text/html"))) {
    throw new ApiError(401, "Cloudflare Access needs verification. Use your approved email, then return to Virgo. No new sound key is needed.", "access_login");
  }
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, j.error ?? `Error ${res.status}`, j.code);
  return j as T;
}

function modal(...content: Node[]) {
  const d = $("modal") as HTMLDialogElement;
  $("modal-body").replaceChildren(...content);
  if (!d.open) d.showModal();
  d.scrollTop = 0;
}
document.addEventListener("click", () => {
  const menu = document.querySelector<HTMLElement>(".add-menu");
  if (menu) menu.hidden = true;
});
const closeModal = () => ($("modal") as HTMLDialogElement).close();

// ---------- state ----------
interface Me {
  user: { id: string; name: string }; member: boolean; owner: boolean;
  plan: { id: string; label: string; pickModels?: boolean; maxProvidersPerAsk: number; crossReview: boolean; maxOwnedTeamRooms: number | null; asksPerHour: number | null; historyDays: number | null; sponsoredCentsPerMonth: number | null; images?: boolean };
  subscription: { status: string; current_period_end: number; provider: string } | null;
  usage: { sponsoredSpentCents: number; sponsoredLimitCents: number | null; asksLastHour: number };
  keys: string[]; serverKeys: string[]; processors: string[]; stripePlans?: ("light" | "pro")[];
  plans: { free: any; light: any; pro: any };
}
let me: Me | null = null;
/** Free accounts use Auto (Frozen AI picks). Choosing the AIs is part of Light and Pro. */
const canPick = () => !!me && (me.owner || me.plan.pickModels !== false);
function needsPlan(): boolean {
  if (canPick()) return false;
  if (askMode !== "fi") { askMode = "auto"; saveChain(); }
  toast(`On Free, Frozen AI picks the AIs for you. Choosing them yourself is part of ${APP} Light and Pro.`, true);
  planModal();
  return true;
}
let room = "private";
const modelChoice: Partial<Record<ProviderId, string>> = JSON.parse(localStorage.getItem("fz_models") ?? "{}");
const enabled: Partial<Record<ProviderId, boolean>> = JSON.parse(localStorage.getItem("fz_enabled") ?? '{"gemini":true,"openai":true,"anthropic":true}');
// Pass-off builder (FrostAIGPT network): models answer one after another, each building on the last.
// Systems: Auto (Frozen AI picks the AIs for each question and merges their answers), one model on its own, the team side by side,
// a pass-off chain, or Runner (Claude plans, GPT runs it, Claude checks).
type AskMode = "fi" | "auto" | "solo" | "team" | "chain" | "runner";
// Frost.It (the companion app on its own address) always opens on Auto.
const FROSTIT = isFrostItHost(location.host);
/** The app's name as people see it: Frost.It on its own address, Virgo everywhere else. */
const APP = FROSTIT ? "Frost.It" : "Virgo";
if (FROSTIT && !sessionStorage.getItem("fz_frostit")) { localStorage.setItem("fz_mode", "auto"); sessionStorage.setItem("fz_frostit", "1"); }
if (FROSTIT) {
  document.title = "Frost.It";
  document.body.classList.add("frostit");
  for (const el of document.querySelectorAll(".logo")) el.innerHTML = "Frost<b>.It</b>";
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", "Frost.It");
  document.getElementById("libre-link")?.removeAttribute("hidden");
}
// Auto first: everyone starts on it once, then their own choice sticks (Free stays on Auto).
if (localStorage.getItem("fz_mode_v") !== "2") { localStorage.setItem("fz_mode", "auto"); localStorage.setItem("fz_mode_v", "2"); }
let askMode: AskMode = (["fi", "auto", "solo", "team", "chain", "runner"] as const).find((x) => x === localStorage.getItem("fz_mode")) ?? "auto";
// Start Virgo locally once. Keep the installed app ID, connections and saved model versions.
if (!FROSTIT && !localStorage.getItem("fz_virgo")) {
  askMode = "fi";
  localStorage.setItem("fz_mode", "fi");
  localStorage.setItem("fz_virgo", "1");
}
let soloId: ProviderId = (PROVIDERS.find((p) => p.id === localStorage.getItem("fz_solo"))?.id) ?? "anthropic";
// Frost.it is the assistant you talk to. Chat to talk things through, Build to get complete runnable code.
let intent: "chat" | "build" = localStorage.getItem("fz_intent") === "build" ? "build" : "chat";
let chainSteps: { id: ProviderId; role: string }[] = (() => {
  try {
    const v = JSON.parse(localStorage.getItem("fz_chain") ?? "null");
    if (Array.isArray(v) && v.length) return v.filter((s: any) => PROVIDERS.some((p) => p.id === s?.id)).map((s: any) => ({ id: s.id, role: String(s.role ?? "").slice(0, 200) }));
  } catch {}
  return [{ id: "anthropic", role: "Draft a plan" }, { id: "openai", role: "Write the code" }, { id: "gemini", role: "Find bugs and fix them" }];
})();
const ROLE_IDEAS = ["Draft a plan", "Write the code", "Find bugs and fix them", "Critique and find gaps", "Make it simpler", "Write tests", "Give the final answer"];
const saveChain = () => { localStorage.setItem("fz_chain", JSON.stringify(chainSteps)); localStorage.setItem("fz_mode", askMode); };
const modelCache: Partial<Record<ProviderId, string[]>> = {};
// Easy mode (for seniors and first-timers): big text, one AI picked for you, no extra buttons.
let easy = localStorage.getItem("fz_easy") === "1";
const EASY_ORDER: ProviderId[] = ["gemini", "anthropic", "openai", "xai", "meta", "groq", "deepseek", "github", "mistral"];
const EASY_PREFER: Record<ProviderId, RegExp[]> = {
  anthropic: [/sonnet/, /opus/, /claude/],
  openai: [/^gpt-\d+(\.\d+)?(-[a-z]+)?$/, /^gpt-4o$/, /^gpt/],
  gemini: [/^gemini-[\d.]+-pro$/, /pro-latest$/, /pro/, /flash$/, /flash/],
  xai: [/^grok-\d[\w.]*$/, /grok/],
  meta: [/muse/, /./],
  groq: [/llama-4-maverick/, /llama/, /gpt-oss-120b/, /gpt-oss/, /./],
  deepseek: [/deepseek-chat/, /./], github: [/gpt-4\.1$/, /gpt/, /./], mistral: [/mistral-large-latest/, /large/, /./],
};
// Model picking, made simple: only each AI's own chat models are offered, and the best one is
// picked for you. A saved choice that isn't a chat model (an agent or preview build) is dropped.
const FAMILY: Record<ProviderId, RegExp> = {
  openai: /^(gpt-|o[134](?:-|$))/i, anthropic: /^claude-/i, gemini: /^gemini-/i, xai: /^grok-/i, meta: /^(?:meta[.\/-])?(muse|llama)/i,
  groq: /^(?!.*(whisper|orpheus|tts|playai|guard|compound|distil))[\w.\/:-]+$/i,
  deepseek: /^deepseek-/i, github: /./, mistral: /^(mistral|codestral|magistral|ministral|pixtral|devstral)/i,
};
const NOT_CHAT = /embed|image|audio|tts|vision-only|transcrib|realtime|whisper|search|moderation|instruct-|native-audio|code-interpreter|computer-use|deep-research|video|live-|robotics/i;
function chatModels(id: ProviderId, list: string[]): string[] {
  const ok = list.filter((m) => FAMILY[id].test(m) && !NOT_CHAT.test(m));
  return ok.length ? ok : list;
}
function bestModel(id: ProviderId, list: string[]): string | undefined {
  const newest = [...chatModels(id, list)].sort().reverse();
  return EASY_PREFER[id].map((re) => newest.find((m) => re.test(m) && !/(mini|nano|lite|preview|exp-|vision)/.test(m))).find(Boolean)
    ?? newest.find((m) => !/preview|exp-/.test(m)) ?? newest[0];
}
/** The model to use for an AI: the saved choice, or the best one on the person's key. */
async function ensureModel(id: ProviderId): Promise<string> {
  const saved = modelChoice[id]?.trim();
  if (saved) return saved;
  try {
    const list = await catalog(id);
    const m = bestModel(id, list);
    if (m) { modelChoice[id] = m; localStorage.setItem("fz_models", JSON.stringify(modelChoice)); return m; }
  } catch { /* no key or couldn't list */ }
  return "";
}
for (const id of Object.keys(modelChoice) as ProviderId[]) {
  if (FAMILY[id] && (!FAMILY[id].test(modelChoice[id] ?? "") || NOT_CHAT.test(modelChoice[id] ?? ""))) delete modelChoice[id];
}
localStorage.setItem("fz_models", JSON.stringify(modelChoice));
function setEasy(on: boolean) {
  easy = on; localStorage.setItem("fz_easy", on ? "1" : "0");
  document.body.classList.toggle("easy", on);
  $("btn-easy").textContent = on ? "Easy mode: on" : "Easy mode: off";
}
/** One AI the person can use, with a model picked for them. */
async function easyPick(): Promise<{ id: ProviderId; model: string } | null> {
  const usable = EASY_ORDER.filter((id) => me!.keys.includes(id) || me!.serverKeys.includes(id));
  for (const id of usable) {
    if (modelChoice[id]?.trim()) return { id, model: modelChoice[id]!.trim() };
    try {
      const list = await catalog(id);
      const model = bestModel(id, list);
      if (model) { modelChoice[id] = model; localStorage.setItem("fz_models", JSON.stringify(modelChoice)); return { id, model }; }
    } catch { /* try the next AI */ }
  }
  return null;
}
interface Att { name: string; mime: string; data: string; kind: "text" | "image"; size: number; preview?: string }
const modes = ["auto", "save", "full"] as const;
let governor = modes.find(m => m === localStorage.getItem("fz_governor")) ?? "auto";
function showGovernor() {
  $("btn-governor").textContent = "API governor · " + governor.toUpperCase();
}
showGovernor();
$("btn-governor").onclick = () => {
  const choices = modes.map((mode, i) => {
    const button = h("button", { type: "button", className: governor === mode ? "primary" : "ghost" },
      ["Auto · adapt to the task", "Save · shorter context and replies", "Full · original limits"][i]);
    button.onclick = () => {
      governor = mode;
      localStorage.setItem("fz_governor", mode);
      showGovernor(); closeModal();
    };
    return button;
  });
  closeDrawer();
  modal(h("h2", {}, "API governor"), h("p", {}, "Auto and Save may omit older messages from each API call. Build keeps the full reply limit. Your saved chat stays intact."), h("div", { className: "drawer-foot" }, ...choices));
};
let lastAsk: { prompt: string; requestId: string; providers: { id: ProviderId; model: string; role?: string }[]; crossReview: boolean; attachments: Att[]; waiv?: boolean; mode?: "fi" | "chain" | "runner" | "frozen" | "team"; admins?: ProviderId[]; intent?: "chat" | "build" } | null = null;
let pending: Att[] = [];

// ---------- Android "Open with" ----------
// The Virgo Android app lists itself for sound keys, lesson files and text/code files.
// Chrome hands the opened file to the page through the launch queue.
let launched: File[] = [];
const isWav = (f: File) => /\.wav$/i.test(f.name) || /wav/i.test(f.type);
const launchReady = new Promise<void>((done) => {
  const lq = (window as any).launchQueue;
  if (!lq || !new URLSearchParams(location.search).has("open")) return done();
  setTimeout(done, 2000);
  lq.setConsumer(async (params: { files?: { getFile(): Promise<File> }[] }) => {
    for (const handle of params.files ?? []) { try { launched.push(await handle.getFile()); } catch { /* skip unreadable */ } }
    done();
    if (me?.member && $("prompt")) await useLaunchedFiles(); // app was already open
  });
});
async function useLaunchedFiles() {
  const files = launched.splice(0);
  if (!files.length) return;
  if (files.some(isWav)) toast("You're already signed in. Opened sound keys aren't needed now.");
  const rest = files.filter((f) => !isWav(f));
  if (rest.length) await addFiles(rest);
}

// ---------- auth views ----------
function inviteFromHash(): string {
  const m = location.hash.match(/invite=([0-9a-f]{48})/);
  return m ? m[1] : "";
}

function chrome(signedIn: boolean) {
  for (const id of ["btn-menu", "model-pill", "btn-new"]) $(id).hidden = !signedIn;
  $("brand").hidden = signedIn;
  if (!signedIn) closeDrawer();
}

function authView() {
  chrome(false);
  const invite = inviteFromHash();
  const inboxLogin = sessionStorage.getItem("fz_next") === "frostbox";
  const tabIn = h("button", { type: "button", role: "tab", "aria-selected": invite ? "false" : "true" }, "Sign in");
  const tabNew = h("button", { type: "button", role: "tab", "aria-selected": invite ? "true" : "false" }, "Create sound key");
  const pane = h("div");
  const show = (which: "in" | "new") => {
    tabIn.setAttribute("aria-selected", String(which === "in"));
    tabNew.setAttribute("aria-selected", String(which === "new"));
    pane.replaceChildren(which === "in" ? signInForm(inboxLogin) : createForm(invite));
  };
  tabIn.onclick = () => show("in");
  tabNew.onclick = () => show("new");
  $("view").replaceChildren(
    h("section", { className: "hero" },
      FROSTIT ? h("h1", {}, "Frost.It. ", h("span", {}, "Your AI companion.")) : h("h1", {}, "Virgo ", h("span", {}, location.origin === VIRGO_ORIGIN ? "2027" : "Ask")),
      h("p", { className: "muted" }, FROSTIT
        ? "Ask Frost.it anything, by typing or talking. It picks the best AI for each question, from Gemini, Claude, GPT, Grok and Muse. Same account as Virgo. You sign in"
        : "Start with DINO or choose from up to 12 models. Your existing sound key opens Virgo and FrostBox. Its passphrase stays on your device."),
      h("div", { className: "card" }, h("div", { className: "tabs-auth", role: "tablist" }, tabIn, inboxLogin ? null : tabNew), pane),
      !FROSTIT && !inboxLogin && h("a", { className: "local-link", href: FI_ROOT }, "Connect DINO to another app →"),
      h("a", { className: "local-link", href: "/local" }, "Run Frost.it locally ↗"),
      h("p", { className: "small muted" }, "fOTR sound keys use your browser's built-in encryption (ECDSA P-256, AES-256-GCM, PBKDF2). The design hasn't had an independent security audit yet."),
    ),
  );
  show(invite && !inboxLogin ? "new" : "in");
  if (inboxLogin) pane.before(h("p", {}, "Choose the original .wav file for the Virgo account linked to FrostBox. Search Downloads for “frozengpt-soundkey”. An account ID starting with fk_ cannot sign you in."));
  if (location.hash === "#fi") pane.before(h("p", {}, "Sign in with your existing sound key to open FI settings and test DINO."));
  if(location.hash==="#waiv-pick") pane.before(h("p",{className:"muted"},"Sign in to check your saved AI connections, or use FrostWAIV above without a key."));
}

async function readFile(f: File): Promise<ArrayBuffer> { return f.arrayBuffer(); }

function signInForm(inboxLogin: boolean): HTMLElement {
  const file = h("input", { type: "file", required: true }) /* no accept filter: Android grays out WAVs saved with an unknown type; openSoundKey checks the file */;
  const pass = h("input", { type: "password", autocomplete: "current-password", required: true });
  const status = h("p", { className: "small muted", role: "status" });
  const go = h("button", { className: "primary", type: "submit" }, "Unlock and sign in");
  const form = h("form", {},
    h("label", {}, "Your sound key (.wav)"), file,
    h("label", {}, "Passphrase"), pass,
    h("div", { style: "margin-top:16px" }, go), status);
  const key = launched.find(isWav);
  if (key) {
    // Opened from Android's "Open with": the sound key is already picked.
    launched = launched.filter((f) => f !== key);
    const dt = new DataTransfer(); dt.items.add(key); file.files = dt.files;
    status.textContent = `Sound key ${key.name} is ready. Type your passphrase to sign in.`;
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!file.files?.[0]) return;
    go.disabled = true;
    try {
      status.textContent = "Unlocking your sound key on this device…";
      const id = await openSoundKey(await readFile(file.files[0]), pass.value);
      status.textContent = "Signing in…";
      pass.value = "";
      try { await signIn(id); }
      catch (err) {
        if (!inboxLogin || !(err instanceof ApiError) || err.status !== 401) throw err;
        status.textContent = "Virgo didn’t recognize this key. Choose the existing sound key linked to FrostBox.";
        return;
      }
      await boot(inboxLogin ? id.userId : undefined);
    } catch (err: any) {
      if (inboxLogin && err instanceof ApiError) {
        status.textContent = err.message;
        return;
      }
      status.textContent = "";
      toast(err instanceof SoundKeyError || err instanceof ApiError ? err.message : "Couldn't read that sound key.", true);
    } finally {
      go.disabled = false;
    }
  };
  return form;
}

async function signIn(id: Identity) {
  const ch = await api<{ challengeId: string; nonce: string; host: string }>("/api/auth/challenge", { body: { purpose: "login" } });
  const signature = await sign(id.signingKey, challengeMessage("login", ch.challengeId, ch.nonce, location.host));
  await api("/api/auth/login", { body: { challengeId: ch.challengeId, userId: id.userId, signature } });
}

function createForm(invite: string): HTMLElement {
  const name = h("input", { type: "text", maxLength: 40, autocomplete: "nickname", required: true, placeholder: "What should people see?" });
  const pass = h("input", { type: "password", autocomplete: "new-password", minLength: 12, required: true });
  const pass2 = h("input", { type: "password", autocomplete: "new-password", minLength: 12, required: true });
  const inv = h("input", { type: "text", value: invite, placeholder: "Optional", autocomplete: "off" });
  const status = h("p", { className: "small muted" });
  const go = h("button", { className: "primary", type: "submit" }, "Create my sound key");
  const form = h("form", {},
    h("label", {}, "Display name"), name,
    h("label", {}, "Passphrase (12 characters or more)"), pass,
    h("label", {}, "Passphrase again"), pass2,
    h("label", {}, "Invite code"), inv,
    h("div", { className: "warn small" }, "Your sound key and passphrase are the only way into your account. Nobody, including the site owner, can recover them for you. Keep the file somewhere safe, like a password manager or a USB stick, and don't convert it to MP3."),
    h("div", { style: "margin-top:16px" }, go), status);
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (pass.value.length < 12) return toast("Use a passphrase of 12 characters or more.", true);
    if (pass.value !== pass2.value) return toast("The two passphrases don't match.", true);
    go.disabled = true;
    try {
      status.textContent = "Making your key on this device and locking it with your passphrase…";
      const id = await createSoundKey(pass.value);
      pass.value = pass2.value = "";
      status.textContent = "Registering your public key…";
      const ch = await api<{ challengeId: string; nonce: string }>("/api/auth/challenge", { body: { purpose: "register" } });
      const signature = await sign(id.signingKey, challengeMessage("register", ch.challengeId, ch.nonce, location.host));
      await api("/api/auth/register", { body: { challengeId: ch.challengeId, publicKey: b64(id.publicKeySpki), signature, name: name.value, invite: inv.value.trim() } });
      history.replaceState(null, "", location.pathname + location.search);
      saveKeyStep(id, id.wav);
    } catch (err: any) {
      status.textContent = "";
      toast(err?.message ?? "Couldn't create the sound key.", true);
    } finally {
      go.disabled = false;
    }
  };
  return form;
}

function saveKeyStep(id: Identity, wav: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
  const fileName = soundKeyFilename(id.userId);
  const cont = h("button", { className: "primary", disabled: true }, "I saved it, continue");
  const dl = h("a", { href: url, download: fileName, className: "badge", style: "display:inline-block;padding:10px 16px;text-decoration:none" }, `Download ${fileName}`);
  dl.onclick = () => setTimeout(() => (cont.disabled = false), 400);
  cont.onclick = () => { URL.revokeObjectURL(url); boot(); };
  $("view").replaceChildren(h("section", { className: "hero" }, h("div", { className: "card" },
    h("h2", {}, "Save your sound key"),
    h("p", {}, "This WAV file is your login. Listen to it if you like: it's your encrypted key, sung as a 1000 Hz tone."),
    h("audio", { controls: true, src: url, style: "width:100%;margin:8px 0" }),
    h("p", {}, dl),
    h("p", { className: "small muted" }, "Your account ID: ", h("span", { className: "mono" }, id.userId), " ", copyBtn(id.userId)),
    cont)));
}

function pendingView() {
  chrome(false);
  const inv = h("input", { type: "text", placeholder: "Invite code", value: inviteFromHash() });
  const redeem = h("button", { className: "primary" }, "Use invite");
  redeem.onclick = async () => {
    try { await api("/api/invites/redeem", { body: { token: inv.value.trim() } }); history.replaceState(null, "", location.pathname + location.search); boot(); }
    catch (e: any) { toast(e.message, true); }
  };
  const out = h("button", { className: "ghost" }, "Sign out");
  out.onclick = signOut;
  $("view").replaceChildren(h("section", { className: "hero" }, h("div", { className: "card" },
    h("h2", {}, "You're on the list"),
    h("p", {}, `${APP} is invite-only for now. The owner can approve your request, or you can use an invite code.`),
    h("p", { className: "small muted" }, "Your account ID: ", h("span", { className: "mono" }, me!.user.id), " ", copyBtn(me!.user.id)),
    h("div", { className: "row" }, inv, redeem), h("p", {}, out))));
}

function copyBtn(text: string): HTMLButtonElement {
  const b = h("button", { className: "ghost", type: "button" }, "Copy");
  b.onclick = () => navigator.clipboard.writeText(text).then(() => toast("Copied."), () => toast("Couldn't copy. Select the ID and copy it.", true));
  return b;
}

async function signOut() {
  try { await api("/api/auth/logout", { body: {} }); }
  catch { return toast("Sign out failed. Check your connection and try again.", true); }
  sessionStorage.removeItem("fz_connect");
  location.replace("/");
}

// ---------- shell: drawer, chats, model picker ----------
function money(c: number) { return `$${(c / 100).toFixed(2)}`; }
const newChatId = () => "chat:" + [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");

function openDrawer() {
  $("drawer").hidden = $("scrim").hidden = false;
  $("btn-menu").setAttribute("aria-expanded", "true");
  $("view").inert = true;
  renderSystems();
  $("btn-close").focus();
  loadRooms();
}

/** The slide-out system picker: one model, the team side by side, or a pass-off chain. */
function renderSystems() {
  const pick = (mode: typeof askMode, id?: ProviderId) => {
    if (mode !== "auto" && mode !== "fi" && needsPlan()) { closeDrawer(); return; }
    if (mode !== "fi" && mode !== "auto") setEasy(false);
    askMode = mode; if (id) { soloId = id; localStorage.setItem("fz_solo", id); }
    saveChain(); closeDrawer(); workspace();
  };
  const row = (label: string, sub: string, on: boolean, color: string, fn: () => void) => {
    const b = h("button", { type: "button", className: "sys-row" + (on ? " on" : ""), "aria-pressed": String(on), style: `--c:${color}` },
      h("span", { className: "dot" }), h("span", { className: "nm" }, label), h("small", {}, sub));
    b.onclick = fn;
    return b;
  };
  const has = (id: ProviderId) => !!me && (me.keys.includes(id) || me.serverKeys.includes(id));
  $("system-list").replaceChildren(
    row("DINO", "Frozen Intelligence · no external calls", askMode === "fi", "var(--waiv)", () => pick("fi")),
    row("Auto", "Frozen AI picks the AIs and merges their answers", askMode === "auto", "#7fd1ff", () => pick("auto")),
    ...PROVIDERS.map((p) => row(p.label, has(p.id) ? "on its own" : "no key yet", askMode === "solo" && soloId === p.id, p.color, () => pick("solo", p.id))),
    row("Team", "side by side", askMode === "team", "var(--ice)", () => pick("team")),
    row("Pass-off chain", "FrostAIGPT network", askMode === "chain", "#c99bff", () => pick("chain")),
    row("Runner", "Claude plans · GPT runs · Claude checks", askMode === "runner", "#7fe0b0", () => pick("runner")),
    (() => { const b = h("button", { type: "button", className: "quiet sys-edit" }, "Edit team, chain and admins…"); b.onclick = () => { closeDrawer(); modelSheet(); }; return b; })(),
  );
}
function closeDrawer() {
  if ($("drawer").hidden) return;
  $("view").inert = false;
  $("drawer").hidden = $("scrim").hidden = true;
  $("btn-menu").setAttribute("aria-expanded", "false");
  $("btn-menu").focus({ preventScroll: true });
}
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("drawer").hidden) closeDrawer();
});

function renderNav() {
  if (!me) return;
  chrome(true);
  const plan = $("plan");
  plan.textContent = me.owner ? "Owner · no limits" : `${me.plan.label} plan · ${me.usage.asksLastHour}/${me.plan.asksPerHour} this hour`;
  $("btn-upgrade").hidden = me.owner || me.plan.id !== "free";
  $("btn-chain").onclick = () => { closeDrawer(); chainModal(); };
$("btn-admin").hidden = !me.owner;
  $("model-names").textContent = modelSummary();
}

function openRoom(r: string) {
  if (room === r) return closeDrawer();
  room = r;
  pending = [];
  lastAsk = null;
  closeDrawer();
  workspace();
}

async function loadRooms() {
  const [{ chats }, { rooms }] = await Promise.all([
    api<{ chats: { room: string; title: string }[] }>("/api/chats"),
    api<{ rooms: { id: string; name: string; role: string }[] }>("/api/rooms"),
  ]).catch((e) => { toast(e.message, true); return [{ chats: [] }, { rooms: [] }] as any; });
  const item = (r: string, title: string, deletable: boolean) => {
    const open = h("button", { title }, title);
    open.onclick = () => openRoom(r);
    const del = deletable ? h("button", { className: "del", "aria-label": `Delete ${title}`, title: "Delete chat" }, "✕") : null;
    if (del) del.onclick = async () => {
      if (!confirm(`Delete "${title}"? This can't be undone.`)) return;
      try { await api(`/api/chats/${r}`, { method: "DELETE" }); }
      catch (e: any) { return toast(e.message, true); }
      if (room === r) openRoom(newChatId());
      loadRooms();
    };
    return h("div", { className: "chat-item" + (r === room ? " active" : "") }, open, del);
  };
  $("chat-list").replaceChildren(...(chats.length ? chats.map((c: any) => item(c.room, c.title, true)) : [h("p", { className: "muted small", style: "padding:0 10px" }, "Your chats show up here.")]));
  $("team-wrap").hidden = !rooms.length;
  $("team-list").replaceChildren(...rooms.map((r: any) => item(`team:${r.id}`, `# ${r.name}`, false)));
}

/** The sixth AI: FrostWAIV answers from your lesson pack, with no key and no cost. */
function waivPanel(): HTMLElement {
  const box = h("input", { type: "checkbox", checked: waivOn, disabled: !waivLessons });
  box.onchange = () => { waivOn = box.checked; localStorage.setItem("fz_waiv", waivOn ? "1" : "0"); $("model-names").textContent = modelSummary(); };
  const head = h("header", {}, h("label", {}, box, h("span", { className: "swatch" }), "FrostWAIV"), h("small", { className: "ok" }, "free"));
  const note = h("div", { className: "note" }, waivLessons
    ? `Answers from ${waivLessons} lesson${waivLessons === 1 ? "" : "s"}. It speaks up when it has a lesson for your question${askMode === "team" ? ", and says so when it doesn't" : ""}.`
    : me!.owner ? "No lessons yet. Add your lesson pack in Admin." : "No lessons yet.");
  return h("div", { className: "prov", style: "--c:var(--waiv)" }, head, note);
}

// Side by side can ask up to three models from one AI. The first is its main pick; these are the rest.
const MORE_MODELS = 2;
const moreModels: Partial<Record<ProviderId, string[]>> = (() => { try { return JSON.parse(localStorage.getItem("fz_more") ?? "{}") ?? {}; } catch { return {}; } })();
const saveMore = () => localStorage.setItem("fz_more", JSON.stringify(moreModels));
const extraModels = (id: ProviderId) => [...new Set((moreModels[id] ?? []).filter((m) => m && m !== modelChoice[id]))].slice(0, MORE_MODELS);

function providerPanel(p: (typeof PROVIDERS)[number]): HTMLElement {
  const hasKey = me!.keys.includes(p.id) || me!.serverKeys.includes(p.id);
  const extras = h("div", { className: "more-models" });
  const box = h("input", { type: "checkbox", checked: !!enabled[p.id] });
  const sel = h("select", { "aria-label": `${p.label} model` });
  const note = h("div", { className: "note" });
  box.onchange = () => { enabled[p.id] = box.checked; localStorage.setItem("fz_enabled", JSON.stringify(enabled)); $("model-names").textContent = modelSummary(); };
  sel.onchange = () => { modelChoice[p.id] = sel.value; localStorage.setItem("fz_models", JSON.stringify(modelChoice)); };
  const fill = (all: string[]) => {
    const models = chatModels(p.id, all);
    const best = bestModel(p.id, all);
    sel.replaceChildren(...models.map((m) => h("option", { value: m }, m === best ? `${m} (recommended)` : m)));
    if (modelChoice[p.id] && models.includes(modelChoice[p.id]!)) sel.value = modelChoice[p.id]!;
    else if (best) { sel.value = best; modelChoice[p.id] = best; localStorage.setItem("fz_models", JSON.stringify(modelChoice)); }
    // Side by side: add a second or third model from this AI. Each answers in its own tab.
    const drawExtras = () => {
      if (askMode !== "team") return extras.replaceChildren();
      const list = (moreModels[p.id] = extraModels(p.id).filter((m) => models.includes(m)));
      const rows = list.map((m, i) => {
        const pick = h("select", { "aria-label": `${p.label} model ${i + 2}` }, ...models.map((x) => h("option", { value: x, selected: x === m }, x)));
        pick.onchange = () => { list[i] = pick.value; saveMore(); drawExtras(); $("model-names").textContent = modelSummary(); };
        const del = h("button", { type: "button", className: "tiny", "aria-label": `Remove ${m}` }, "✕");
        del.onclick = () => { list.splice(i, 1); saveMore(); drawExtras(); $("model-names").textContent = modelSummary(); };
        return h("div", { className: "row" }, pick, del);
      });
      const unused = models.filter((m) => m !== modelChoice[p.id] && !list.includes(m));
      const add = h("button", { type: "button", className: "quiet small" }, "+ Add another model");
      add.onclick = () => { list.push(best && unused.includes(best) ? best : unused[0]); saveMore(); drawExtras(); $("model-names").textContent = modelSummary(); };
      extras.replaceChildren(...rows, ...(list.length < MORE_MODELS && unused.length ? [add] : []));
    };
    sel.addEventListener("change", drawExtras);
    drawExtras();
  };
  const head = h("header", {}, h("label", {}, box, h("span", { className: "swatch" }), p.label, adminTag(p)), hasKey ? h("small", { className: "ok" }, "key ✓") : null);
  if (!hasKey) {
    note.append("No key yet. ", Object.assign(h("a", { href: "#" }, "Add your key"), { onclick: (e: Event) => { e.preventDefault(); settingsModal(); } }), ".");
    return h("div", { className: "prov", style: `--c:${p.color}` }, head, note);
  }
  if (modelCache[p.id]) fill(modelCache[p.id]!);
  else {
    sel.append(h("option", {}, "Loading models…"));
    catalog(p.id).then(models => {
      modelCache[p.id] = models.sort();
      fill(modelCache[p.id]!);
    }).catch((e) => { sel.replaceChildren(h("option", {}, "Couldn't load")); note.textContent = e.message; });
  }
  return h("div", { className: "prov", style: `--c:${p.color}` }, head, sel, extras, note);
}

let crossReview = false;
// FrostWAIV runs under the trainer's own origin. No postMessage, account
// data, prompt, attachments, provider keys or chat history cross the frame.
function waivButton(label:string, fn:()=>void, cls="waiv-choice") {
  const b=h("button",{type:"button",className:cls},label);
  b.onclick=fn;
  return b;
}
function openWAIV(){
  closeDrawer();
  const frame=h("iframe",{title:"FrostWAIV private trainer",className:"waiv-frame",referrerPolicy:"no-referrer"});
  frame.setAttribute("sandbox","allow-scripts allow-same-origin allow-downloads allow-popups allow-popups-to-escape-sandbox");
  frame.src="https://wav.finux.tech/";
  const panel=h("div",{className:"waiv-panel"},
    h("div",{className:"waiv-nav"},
      h("a",{href:"https://wav.finux.tech/",target:"_blank",rel:"noopener noreferrer",className:"local-link"},"Open full screen"),
      me?.member && $("prompt") ? waivButton("Check my AIs",checkWAIV,"waiv-switch") : h("span",{className:"small muted"},"No key needed")),
    frame);
  modal(panel);
  const dialog=$<HTMLDialogElement>("modal");
  dialog.addEventListener("close",()=>panel.remove(),{once:true});
}
function checkWAIV(){
  if(!me?.member || !$("prompt")) return openWAIV();
  const user = me, prompt=$<HTMLTextAreaElement>("prompt");
  const status=h("p",{className:"muted","aria-live":"polite"},"Checking the model lists for your saved connections…");
  const list=h("div",{className:"waiv-list"});
  const box=h("div",{},h("h2",{},"FrostWAIV · Check my AIs"),status,list,
    h("p",{className:"small muted"},"This checks model names only. The suggestion uses local task presets. It cannot verify cost, credits or image support. Selecting a model keeps your draft here. Send shares the draft, attachments and recent chat with that provider."),
    waivButton("Use FrostWAIV on this device",openWAIV));
  modal(box);
  const rows=PROVIDERS.map(p=>{
    const note=h("small",{className:"muted"},user.keys.includes(p.id)?"Checking…":"No saved key");
    const action=waivButton("Select",()=>{},"waiv-switch"); action.hidden=true;
    const row=h("div",{className:"waiv-result"},h("div",{},h("strong",{},p.label),note),action);
    list.append(row);return {row,note,action};
  });
  const current=()=>box.isConnected && $<HTMLDialogElement>("modal").open && me===user && prompt.isConnected;
  void Promise.all(PROVIDERS.map(async(p,i)=>{
    const {note,action}=rows[i];
    const result=await check(p.id,user.keys.includes(p.id),modelChoice[p.id],async id=>{
      const resp=await api<{models:string[]}>("/api/models/"+id);
      return resp.models;
    });
    if(!current())return result;
    const model=result.model;
    note.textContent=model || ({missing:"No saved key",error:"Couldn’t check this connection",empty:"No matching chat model listed",listed:"Listed"})[result.state];
    if(model){
      action.hidden=false;
      action.onclick=()=>{
        if(!current())return;
        modelChoice[p.id]=model;
        localStorage.setItem("fz_models",JSON.stringify(modelChoice));
        if(needsPlan())return;askMode="solo";soloId=p.id;localStorage.setItem("fz_solo",p.id);saveChain();
        if(easy)setEasy(false);
        closeModal();workspace();
        toast(p.label+" selected. Review your draft before sending.");
      };
    }
    return result;
  })).then(results=>{
    if(!current())return;
    const out=recommend(results,prompt.value,pending.some(x=>x.mime?.startsWith("image/")),intent==="build");
    const index=PROVIDERS.findIndex(p=>p.id===out.pick);
    if(index<0){
      status.textContent="No connected chat models were listed. You can still use the local trainer without a key.";
      return;
    }
    const chosen=rows[index];
    chosen.row.classList.add("waiv-first");
    list.prepend(chosen.row);
    status.textContent=results.filter(r=>r.model).length+" of "+PROVIDERS.length+" listed a chat model. Suggested "+PROVIDERS[index].label+" ("+out.reason+").";
  });
}


function useVirgoModel(id?: ProviderId, model?: string) {
  if (id && model) {
    if (needsPlan()) return;
    soloId = id;
    modelChoice[id] = model;
    localStorage.setItem("fz_models", JSON.stringify(modelChoice));
    localStorage.setItem("fz_solo", id);
    askMode = "solo";
    setEasy(false);
  } else {
    askMode = "fi";
  }
  saveChain();
  lastAsk = null;
  closeModal();
  closeDrawer();
  if (appMode !== "chat") { location.assign(chatHref()); return; }
  workspace();
  $("prompt").focus();
}

function fiPanel() {
  const use = h("button", { type: "button", className: "primary", onclick: () => useVirgoModel() }, "Ask DINO");
  const endpoint = location.origin + FI_ROOT;
  const info = h("p", { className: "small muted", role: "status" });
  const copy = h("button", { type: "button", className: "quiet" }, "Copy 5-minute FI token");
  const issueToken = () => api<{ access_token: string }>("/api/fi/token", { body: {} });
  const test = h("button", { type: "button", className: "accent" }, "Test DINO");
  test.onclick = async () => {
    test.disabled = copy.disabled = true;
    info.textContent = "Checking FI access and DINO…";
    try {
      const token = await issueToken();
      // Exercise a real FI client request without cookie fallback or clipboard access.
      const result = await fetch(endpoint + "/chat/completions", {
        method: "POST", credentials: "omit", redirect: "error",
        headers: { "content-type": "application/json", authorization: "Bearer " + token.access_token },
        body: JSON.stringify({ model: FI_MODEL, messages: [{ role: "user", content: "Who are you?" }], stream: false }),
      });
      if (!result.ok) throw Error();
      const answer = await result.json();
      if (answer.model !== FI_MODEL || !answer.choices?.[0]?.message?.content || answer.fi?.external !== false) throw Error();
      info.textContent = answer.fi.matched ? "DINO answered from a local lesson." : "DINO connected. No matching lesson found.";
    } catch { info.textContent = "DINO check failed. Sign in again on this site and retry."; }
    finally { test.disabled = copy.disabled = false; }
  };
  copy.onclick = async () => {
    test.disabled = copy.disabled = true;
    try {
      const token = await issueToken();
      await navigator.clipboard.writeText(token.access_token);
      info.textContent = "Copied. Use only in a trusted app. Signing out ends access.";
    } catch { info.textContent = "Couldn’t copy a token. Check clipboard permission and your session."; }
    finally { test.disabled = copy.disabled = false; }
  };
  return h("section", { className: "prov fi-card" },
    h("header", {}, "Frozen Intelligence", h("small", { className: "ok" }, "Built in")),
    h("p", { className: "small muted" }, "DINO answers from FrostWAIV lessons on this server. No extra key or paid fallback."),
    use,
    h("details", { open: location.hash === "#fi" }, h("summary", {}, "FI API for other apps"),
      h("p", { className: "small" }, "OpenAI-compatible text chat · model dino · streaming off"),
      h("code", {}, endpoint), copyBtn(endpoint),
      h("p", { className: "small muted" }, "Keep your token private. It works only with the base URL above."),
      location.origin === ADMIN_ORIGIN && h("p", { className: "small" },
        h("a", { href: VIRGO_ORIGIN + "/chat#fi" }, "Open Virgo 2027"), " to get a token for virgo.finux.tech."),
      test, copy, info));
}

const catalogs = new Map<ProviderId, Promise<string[]>>();
function catalog(id: ProviderId): Promise<string[]> {
  if (modelCache[id]) return Promise.resolve(modelCache[id]!);
  if (!catalogs.has(id)) catalogs.set(id, api<{ models: string[] }>(`/api/models/${id}`)
    .then(r => modelCache[id] = r.models.sort()).finally(() => catalogs.delete(id)));
  return catalogs.get(id)!;
}

function virgoPicker() {
  const list = h("div", { className: "virgo-list" });
  const native = h("button", { type: "button", "aria-pressed": String(askMode === "fi"), onclick: () => useVirgoModel() },
    h("strong", {}, "DINO"), h("small", {}, "Frozen Intelligence · included"));
  list.append(native);
  const status = h("p", { className: "small muted", role: "status" }, "Checking connected models…");
  const section = h("section", { className: "virgo-picker" }, h("h3", {}, "Virgo Ask"), status, list);
  const connected = PROVIDERS.filter(p => me!.keys.includes(p.id) || me!.serverKeys.includes(p.id));
  if (!canPick() || !connected.length) {
    status.textContent = canPick() ? "Connect an AI for more choices." : "DINO is included. Auto can use your connected providers.";
    return section;
  }
  let failed = 0;
  void Promise.all(connected.map(async ({ id }) => {
    try {
      const models = await catalog(id);
      const usable = models.filter(m => /^[\w./:-]{1,100}$/.test(m) && FAMILY[id].test(m) && !NOT_CHAT.test(m));
      const preferred = modelChoice[id] || "";
      const best = bestModel(id, usable);
      return { id, models: [preferred, best ?? "", ...usable.slice().reverse()].filter(m => usable.includes(m)) };
    } catch { failed++; return { id, models: [] as string[] }; }
  })).then(groups => {
    const choices = virgoChoices(groups);
    status.textContent = `${choices.length + 1} of 12 choices · Select one. External providers may charge and receive this chat’s context.` +
      (failed ? ` Couldn’t load ${failed} provider list(s).` : "");
    for (const { id, model } of choices) {
      const p = PROVIDERS.find(x => x.id === id)!;
      list.append(h("button", { type: "button", "aria-pressed": String(askMode === "solo" && soloId === id && modelChoice[id] === model),
        onclick: () => useVirgoModel(id, model) }, h("strong", {}, p.label), h("small", {}, model)));
    }
  });
  return section;
}

function modelSheet() {
  const cross = h("input", { type: "checkbox", checked: crossReview && me!.plan.crossReview, disabled: !me!.plan.crossReview });
  cross.onchange = () => (crossReview = cross.checked);
  const u = me!.usage;
  const usage = h("p", { className: "small muted" });
  if (me!.owner) usage.textContent = "Owner: no limits. Your saved keys pay for your calls.";
  else if (me!.plan.id === "pro" && u.sponsoredLimitCents) usage.append(`Included usage: ${money(u.sponsoredSpentCents)} of ${money(u.sponsoredLimitCents)} this month`, h("div", { className: "meter" }, h("i", { style: `width:${Math.min(100, (u.sponsoredSpentCents / u.sponsoredLimitCents) * 100)}%` })));
  else usage.textContent = `Free plan: up to ${me!.plan.maxProvidersPerAsk} models per question, with your own keys.`;
  const toggle = h("div", { className: "seg", role: "tablist" },
    ...([["auto", "Auto"], ["team", "Side by side"], ["chain", "Pass-off chain"], ["runner", "Runner"]] as const).map(([id, label]) => {
      const b = h("button", { type: "button", role: "tab", "aria-selected": String(askMode === id || (id === "team" && askMode === "solo")) }, label);
      b.onclick = () => { if (id !== "auto" && needsPlan()) return; askMode = id; saveChain(); setEasy(false); workspace(); modelSheet(); };
      return b;
    }));
  const team = askMode === "team" || askMode === "solo";
  const help = askMode === "fi" ? "DINO uses FrostWAIV lessons. Switch modes for other providers." : askMode === "auto" ? "Frozen AI reads each question, sends it to the ticked AIs that suit it best, and merges their answers into one. Rate answers with 👍 or 👎 and it learns which AI you like for what."
    : askMode === "runner" ? "Runner: Claude plans the work, GPT does it, then Claude checks it and gives the final answer. Needs Claude and GPT connected."
    : team ? "Tick the AIs that should answer. Each one replies in its own tab."
    : "The FrostAIGPT network: each AI does its job, then passes its work to the next. The last one gives the final answer.";
  modal(...([h("h2", {}, "Models"), virgoPicker(), h("div", { className: "waiv-nav" }, waivButton("FrostWAIV · local", openWAIV), waivButton("Check my AIs", checkWAIV)), toggle,
    h("p", { className: "small muted" }, help),
    askMode === "chain" ? chainBuilder() : null,
    team || askMode === "auto" ? null : h("h3", { className: "sub" }, "Model versions"),
    h("div", { className: "models" + (team || askMode === "auto" ? "" : " chain") }, ...PROVIDERS.map(providerPanel), team || askMode === "auto" ? waivPanel() : null),
    askMode === "team" ? h("label", { className: "check" }, cross, h("span", {}, `Admin review by ${adminNames()}. Select at least two models, including a reviewer. GPT answers only.`, me!.plan.crossReview ? "" : " (Pro)")) : null,
    usage].filter(Boolean) as Node[]));
}

function chainBuilder(): HTMLElement {
  const max = Math.min(PROVIDERS.length, me!.plan.maxProvidersPerAsk);
  const ideas = h("datalist", { id: "role-ideas" }, ...ROLE_IDEAS.map((r) => h("option", { value: r })));
  const redraw = () => { saveChain(); $("model-names").textContent = modelSummary(); list.replaceWith(chainBuilder()); };
  const rows = chainSteps.map((s, i) => {
    const sel = h("select", { "aria-label": `Step ${i + 1} model` },
      ...PROVIDERS.filter((p) => p.id === s.id || !chainSteps.some((x) => x.id === p.id)).map((p) => h("option", { value: p.id, selected: p.id === s.id }, p.label)));
    sel.onchange = () => { s.id = sel.value as ProviderId; redraw(); };
    const role = h("input", { type: "text", value: s.role, placeholder: i === chainSteps.length - 1 ? "Give the final answer" : "Its job, e.g. Write the code", list: "role-ideas", maxLength: 200, "aria-label": `Step ${i + 1} job` });
    role.oninput = () => { s.role = role.value; saveChain(); };
    const up = h("button", { type: "button", className: "tiny", disabled: i === 0, "aria-label": "Move up" }, "↑");
    up.onclick = () => { [chainSteps[i - 1], chainSteps[i]] = [chainSteps[i], chainSteps[i - 1]]; redraw(); };
    const down = h("button", { type: "button", className: "tiny", disabled: i === chainSteps.length - 1, "aria-label": "Move down" }, "↓");
    down.onclick = () => { [chainSteps[i + 1], chainSteps[i]] = [chainSteps[i], chainSteps[i + 1]]; redraw(); };
    const del = h("button", { type: "button", className: "tiny", disabled: chainSteps.length <= 1, "aria-label": "Remove step" }, "✕");
    del.onclick = () => { chainSteps.splice(i, 1); redraw(); };
    const color = PROVIDERS.find((p) => p.id === s.id)!.color;
    return h("div", { className: "step", style: `--c:${color}` }, h("span", { className: "num" }, String(i + 1)), sel, role, h("span", { className: "moves" }, up, down, del));
  });
  const add = h("button", { type: "button", disabled: chainSteps.length >= max }, "＋ Add step");
  add.onclick = () => { const next = PROVIDERS.find((p) => !chainSteps.some((s) => s.id === p.id)); if (next) { chainSteps.push({ id: next.id, role: "" }); redraw(); } };
  const list = h("div", { className: "chain-list" }, ideas, ...rows,
    h("div", { className: "row" }, add, chainSteps.length >= max && max < PROVIDERS.length ? h("small", { className: "muted" }, `${me!.plan.label} allows ${max} steps.`) : null));
  return list;
}

// ---------- safe rich text ----------
// Answers are rendered with DOM nodes only, never innerHTML: fenced code, headings,
// lists, **bold**, `code` and http(s) links.
function inline(text: string): Node[] {
  const out: Node[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|https?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?])/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(document.createTextNode(text.slice(last, m.index)));
    const t = m[0];
    if (t.startsWith("`")) out.push(h("code", { className: "ic" }, t.slice(1, -1)));
    else if (t.startsWith("**")) out.push(h("strong", {}, t.slice(2, -2)));
    else out.push(h("a", { href: t, target: "_blank", rel: "noopener noreferrer" }, t));
    last = m.index! + t.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

function renderProse(block: string): Node[] {
  const out: Node[] = [];
  let list: HTMLElement | null = null;
  let para: string[] = [];
  const flush = () => { if (para.length) { out.push(h("p", {}, ...inline(para.join("\n")))); para = []; } };
  for (const line of block.split("\n")) {
    const head = line.match(/^(#{1,4})\s+(.*)$/);
    const item = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (head) { flush(); list = null; out.push(h(head[1].length <= 2 ? "h3" : "h4", {}, ...inline(head[2]))); }
    else if (item) {
      flush();
      if (!list) { list = h(/^\s*\d/.test(line) ? "ol" : "ul"); out.push(list); }
      list.append(h("li", {}, ...inline(item[1])));
    } else if (!line.trim()) { flush(); list = null; }
    else { list = null; para.push(line); }
  }
  flush();
  return out;
}

function renderText(text: string): Node[] {
  const out: Node[] = [];
  text.split(/```[^\n]*\n?/).forEach((part, i) => {
    if (!part) return;
    if (i % 2) {
      const code = part.replace(/\n$/, "");
      const copy = h("button", { className: "ghost tiny", type: "button" }, "Copy");
      copy.onclick = () => copyText(code);
      out.push(h("div", { className: "code" }, copy, h("pre", {}, h("code", {}, code))));
    } else out.push(h("div", { className: "txt" }, ...renderProse(part)));
  });
  return out;
}

function copyText(t: string) {
  navigator.clipboard.writeText(t).then(() => toast("Copied."), () => toast("Couldn't copy.", true));
}

// ---------- attachments ----------
const TEXT_EXT = /\.(txt|md|markdown|json|jsonc|ya?ml|toml|ini|cfg|conf|env\.example|csv|tsv|log|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|ps1|sql|graphql|proto|lua|r|dart|scala|ex|exs|erl|hs|ml|nim|zig|sol|tf|gradle|dockerfile|makefile|gitignore|lock)$/i;
const MAX_FILES = 6, MAX_IMAGES = 4, MAX_TEXT = 200_000, MAX_IMG_BYTES = 1_000_000;

function isText(f: File) { return f.type.startsWith("text/") || /json|xml|yaml|javascript|typescript|x-sh|sql/.test(f.type) || TEXT_EXT.test(f.name) || /^(Dockerfile|Makefile|README|LICENSE)$/i.test(f.name); }

function b64FromBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Shrinks big photos on the device so they fit the 1 MB limit and upload quickly. */
async function prepareImage(f: File): Promise<Att> {
  const ok = ["image/png", "image/jpeg", "image/webp"];
  if (ok.includes(f.type) && f.size <= MAX_IMG_BYTES) {
    const data = b64FromBuffer(await f.arrayBuffer());
    return { name: f.name || "image", mime: f.type, data, kind: "image", size: f.size, preview: `data:${f.type};base64,${data}` };
  }
  const bmp = await createImageBitmap(f);
  for (const max of [1600, 1200, 900]) {
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), "image/jpeg", 0.85));
    if (blob.size <= MAX_IMG_BYTES) {
      const data = b64FromBuffer(await blob.arrayBuffer());
      return { name: (f.name || "image").replace(/\.\w+$/, "") + ".jpg", mime: "image/jpeg", data, kind: "image", size: blob.size, preview: `data:image/jpeg;base64,${data}` };
    }
  }
  throw new Error(`${f.name} is too big even after shrinking.`);
}

async function addFiles(files: FileList | File[]) {
  const target = pending;
  for (const f of Array.from(files)) {
    try {
      if (pending.length >= MAX_FILES) { toast(`Up to ${MAX_FILES} files per question.`, true); break; }
      if (f.type.startsWith("image/")) {
        if (pending.filter((a) => a.kind === "image").length >= MAX_IMAGES) { toast(`Up to ${MAX_IMAGES} images per question.`, true); continue; }
        target.push(await prepareImage(f));
      } else if (isText(f)) {
        const text = await f.text();
        if (text.includes("\u0000")) { toast(`${f.name} looks like a binary file.`, true); continue; }
        if (text.length > MAX_TEXT) { toast(`${f.name} is too long (max ${MAX_TEXT.toLocaleString()} characters).`, true); continue; }
        target.push({ name: f.name, mime: "text/plain", data: text, kind: "text", size: f.size });
      } else toast(`${f.name}: attach text, code or images (PNG, JPEG, WebP). PDFs aren't supported yet.`, true);
    } catch (e: any) { toast(e.message ?? `Couldn't read ${f.name}.`, true); }
  }
  renderChips();
}

function renderChips() {
  const box = document.getElementById("chips");
  if (!box) return;
  box.replaceChildren(...pending.map((a, i) => {
    const x = h("button", { className: "x", type: "button", "aria-label": `Remove ${a.name}` }, "×");
    x.onclick = () => { pending.splice(i, 1); renderChips(); };
    return h("span", { className: "chip" }, a.preview ? h("img", { src: a.preview, alt: "" }) : h("span", { className: "ext" }, (a.name.split(".").pop() ?? "txt").slice(0, 4)), h("span", { className: "nm" }, a.name), x);
  }));
  box.hidden = !pending.length;
}

function githubModal() {
  const target = pending;
  const url = h("input", { type: "url", placeholder: "https://github.com/owner/repo/blob/main/path/file.ts", autocomplete: "off" });
  const go = h("button", { className: "primary" }, "Attach file");
  go.onclick = async () => {
    go.disabled = true;
    try {
      const r = await api<{ name: string; text: string }>("/api/import/github", { body: { url: url.value.trim() } });
      if (pending !== target) return;
      if (pending.length >= MAX_FILES) throw new Error(`Up to ${MAX_FILES} files per question.`);
      pending.push({ name: r.name, mime: "text/plain", data: r.text, kind: "text", size: r.text.length });
      renderChips(); closeModal(); toast(`Attached ${r.name}.`);
    } catch (e: any) { toast(e.message, true); } finally { go.disabled = false; }
  };
  modal(h("h2", {}, "Attach from GitHub"), h("p", { className: "small muted" }, "Paste a link to a file in a public GitHub repo. Its text is attached to your next question for every model."), url, h("div", { style: "margin-top:10px" }, go));
}

function modelSummary(): string {
  if (askMode === "fi") return "DINO · FI";
  if (askMode === "solo") return [PROVIDERS.find((p) => p.id === soloId)!.label, modelChoice[soloId]].filter(Boolean).join(" · ");
  if (askMode === "auto") return "Auto · Frozen AI";
  if (askMode === "runner") return "Claude → GPT → Claude";
  if (askMode === "chain") return chainSteps.map((s) => PROVIDERS.find((p) => p.id === s.id)!.label).join(" → ") || "build a chain";
  const on = [...PROVIDERS.filter((p) => enabled[p.id]).map((p) => p.label + (askMode === "team" && extraModels(p.id).length ? ` ×${extraModels(p.id).length + 1}` : "")), ...(waivActive() ? ["FrostWAIV"] : [])];
  return on.length ? on.join(" · ") : "pick models";
}

const EASY_SUGGESTIONS = ["Explain this in simple words", "Help me write a message to my family", "Is this email a scam?", "What should I cook tonight?"];
const SUGGESTIONS = ["Review this code for bugs", "Explain this error", "Write a Cloudflare Worker that…", "Compare two approaches"];
const FLAKE = '<svg class="flake" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v20M4.9 6l14.2 12M19.1 6L4.9 18M12 2l-2 2m2-2l2 2M12 22l-2-2m2 2l2-2M4.9 6l.4 2.7M4.9 6l2.7-.4M19.1 18l-.4-2.7m.4 2.7l-2.7.4M19.1 6l-2.7-.4m2.7.4l-.4 2.7M4.9 18l2.7.4M4.9 18l.4-2.7"/></svg>';

function workspace() {
  if (me && !canPick() && askMode !== "fi" && askMode !== "auto") { askMode = "auto"; saveChain(); }
  // Frost.It Pro: Pro subscribers (and the owner) see it in the name, with image making unlocked.
  if (FROSTIT && me) for (const el of document.querySelectorAll(".logo")) el.innerHTML = me.owner || me.plan.id === "pro" ? 'Frost<b>.It</b> <small class="pro-tag">Pro</small>' : "Frost<b>.It</b>";
  const draft = $<HTMLTextAreaElement>("prompt");
  renderNav();
  const prompt = h("textarea", { placeholder: intent === "build" ? `Tell ${APP} what to build` : `Message ${APP}`, maxLength: 20000, rows: 1, "aria-label": `Message ${APP}` });
  prompt.id = "prompt";
  prompt.dataset.room = room;
  if (draft?.dataset.room === room) prompt.value = draft.value;
  const modes = h("div", { className: "seg intent", role: "tablist", "aria-label": "Chat or build" },
    ...([["chat", "💬 Chat"], ["build", "🛠 Build"]] as const).map(([id, label]) => {
      const b = h("button", { type: "button", role: "tab", "aria-selected": String(intent === id) }, label);
      b.onclick = () => {
        intent = id; localStorage.setItem("fz_intent", id);
        modes.querySelectorAll("button").forEach((x, k) => x.setAttribute("aria-selected", String((k === 0 ? "chat" : "build") === id)));
        prompt.placeholder = id === "build" ? `Tell ${APP} what to build` : `Message ${APP}`;
        const empty = document.querySelector(".empty"); if (empty) empty.replaceWith(emptyState());
        prompt.focus();
      };
      return b;
    }),
    (() => { const sys = h("button", { type: "button", className: "sys", title: "Choose the system" }, `⇆ ${modelSummary()}`); sys.onclick = openDrawer; return sys; })());
  const send = h("button", { className: "round send", "aria-label": "Send", disabled: true });
  send.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
  const plus = h("button", { className: "round plus", type: "button", "aria-label": "Add files and more" });
  plus.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  const fileIn = h("input", { type: "file", multiple: true, hidden: true, accept: "image/png,image/jpeg,image/webp,image/*,text/*,.md,.json,.yml,.yaml,.toml,.ts,.tsx,.js,.py,.rs,.go,.java,.kt,.c,.h,.cpp,.cs,.sh,.sql,.html,.css,.log,.csv" });
  const menu = h("div", { className: "menu", hidden: true });
  const mi = (label: string, fn: () => void) => { const b = h("button", { type: "button" }, label); b.onclick = () => { menu.hidden = true; fn(); }; return b; };
  menu.append(mi("📎  Files and photos", () => fileIn.click()), mi("🐙  File from GitHub", githubModal), mi("📋  Paste an answer from another AI", pasteModal), mi("🧊  Choose models", modelSheet), mi("🎙  Live voice conference", voiceConference), mi("🌊  Check a WAV for FrostNoise", frostNoiseModal));
  plus.onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  menu.classList.add("add-menu");
  const chips = h("div", { id: "chips", className: "chips", hidden: true });

  const grow = () => { prompt.style.height = "auto"; prompt.style.height = Math.min(prompt.scrollHeight, innerHeight * 0.4) + "px"; send.disabled = !prompt.value.trim(); };
  prompt.addEventListener("input", grow);
  prompt.addEventListener("keydown", (e) => {
    const desktop = matchMedia("(pointer:fine)").matches;
    if (!e.isComposing && e.key === "Enter" && ((desktop && !e.shiftKey) || e.ctrlKey || e.metaKey)) { e.preventDefault(); send.click(); }
  });
  prompt.addEventListener("paste", (e) => { const files = [...(e.clipboardData?.files ?? [])]; if (files.length) { e.preventDefault(); addFiles(files); } });
  fileIn.onchange = () => { if (fileIn.files) addFiles(fileIn.files); fileIn.value = ""; };

  send.onclick = async () => {
    const text = prompt.value.trim();
    if (!text) return;
    if (askMode === "fi") {
      if (pending.length) return toast("DINO takes text only. Remove files or choose a connected model.", true);
      const sig = JSON.stringify([room, text, "fi"]);
      if (!lastAsk || (lastAsk as any).sig !== sig) {
        lastAsk = { prompt: text, requestId: crypto.randomUUID(), providers: [], crossReview: false, attachments: [], mode: "fi" };
        (lastAsk as any).sig = sig;
      }
      return runAsk(lastAsk, send, () => { if (prompt.value.trim() === text) prompt.value = ""; grow(); });
    }
    if (easy) {
      send.disabled = true;
      const pick = await easyPick();
      if (!prompt.isConnected) return;
      send.disabled = false;
      if (!pick) { settingsModal(); return toast("Add one AI key first. Ask the person who set this up for you.", true); }
      const sig = JSON.stringify([room, text, pick, "easy", pending.map((a) => [a.name, a.size])]);
      if (!lastAsk || (lastAsk as any).sig !== sig) {
        lastAsk = { prompt: text, requestId: crypto.randomUUID(), providers: [pick], crossReview: false, attachments: [...pending], admins: [], intent: "chat", mode: "frozen" };
        (lastAsk as any).sig = sig;
      }
      return runAsk(lastAsk, send, () => { prompt.value = ""; grow(); pending = []; renderChips(); });
    }
    const chain = askMode === "chain";
    const runner = askMode === "runner";
    let providers: { id: ProviderId; model: string; role?: string }[] = chain
      ? chainSteps.map((s) => ({ id: s.id, model: (modelChoice[s.id] ?? "").trim(), role: s.role.trim() }))
      : runner
        ? (["anthropic", "openai"] as const).map((id) => ({ id, model: (modelChoice[id] ?? "").trim() }))
      : askMode === "solo"
        ? [{ id: soloId, model: (modelChoice[soloId] ?? "").trim() }]
        : PROVIDERS.filter((p) => enabled[p.id]).flatMap((p) => [
            { id: p.id, model: (modelChoice[p.id] ?? "").trim() },
            ...(askMode === "team" ? extraModels(p.id).map((model) => ({ id: p.id, model })) : []),
          ]);
    if (askMode === "auto") {
      // Frozen AI is the engine here: it gets every ticked, connected AI and picks on the server.
      const connected = PROVIDERS.filter((p) => me!.keys.includes(p.id) || me!.serverKeys.includes(p.id));
      const ticked = connected.filter((p) => enabled[p.id]);
      providers = (ticked.length ? ticked : connected).map((p) => ({ id: p.id, model: (modelChoice[p.id] ?? "").trim() }));
      for (const p of providers) if (!p.model) p.model = await ensureModel(p.id);
      providers = providers.filter((p) => p.model);
      if (!providers.length) { modelSheet(); return toast("Connect an AI first, then Frozen AI can pick for each question.", true); }
    }
    // Fill in any AI that has no model picked yet with its recommended one.
    for (const p of providers) if (!p.model) p.model = await ensureModel(p.id);
    if (runner && providers.some((p) => !p.model)) { modelSheet(); return toast("Runner mode needs Claude and GPT connected, each with a model version picked.", true); }
    const waivOnly = !providers.length && askMode === "team" && waivActive();
    if ((!providers.length && !waivOnly) || providers.some((p) => !p.model)) { modelSheet(); return toast(providers.length ? (chain ? "Add a key and pick a model version for each step." : "Choose a model for each AI you ticked.") : "Pick at least one model.", true); }
    const sig = JSON.stringify([room, text, providers, chain, intent, crossReview, adminIds, pending.map((a) => [a.name, a.size])]);
    if (!lastAsk || (lastAsk as any).sig !== sig) {
      lastAsk = { prompt: text, requestId: crypto.randomUUID(), providers, crossReview: askMode === "team" && crossReview && me!.plan.crossReview, attachments: [...pending], admins: [...adminIds], intent, waiv: !chain && !runner && askMode !== "solo" && waivActive(), ...(chain ? { mode: "chain" as const } : runner ? { mode: "runner" as const } : askMode === "auto" ? { mode: "frozen" as const } : {}) };
      (lastAsk as any).sig = sig;
    }
    await runAsk(lastAsk, send, () => { prompt.value = ""; grow(); pending = []; renderChips(); });
  };

  const talk = h("button", { type: "button", className: "round talk", "aria-label": "Talk instead of typing" });
  talk.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  talk.onclick = voiceConference;
  // Pro: make an image from what's typed (Gemini first, then GPT, then Grok, on your own keys).
  const pic = h("button", { type: "button", className: "round pic", "aria-label": "Make an image", title: "Make an image (Pro)" });
  pic.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-5 4 4 3-3 4 4"/></svg>';
  pic.onclick = async () => {
    const text = prompt.value.trim();
    if (!me!.owner && !me!.plan.images) { toast(`Making images is part of ${APP} Pro.`, true); return planModal(); }
    if (!text) { prompt.focus(); return toast("Describe the image you want first."); }
    pic.disabled = true;
    toast("Making your image. This can take up to a minute.");
    try {
      const r = await api<{ label: string }>("/api/images", { body: { room, prompt: text, requestId: crypto.randomUUID() } });
      prompt.value = ""; grow();
      await loadFeed();
      toast(`${r.label} made your image.`);
    } catch (e: any) { toast(e.message, true); if (e.code === "upgrade_required") planModal(); }
    finally { pic.disabled = false; }
  };
  const box = h("div", { className: "box" }, chips, h("div", { className: "row" }, plus, prompt, talk, pic, send));
  box.addEventListener("dragover", (e) => { e.preventDefault(); box.classList.add("drop"); });
  box.addEventListener("dragleave", () => box.classList.remove("drop"));
  box.addEventListener("drop", (e) => { e.preventDefault(); box.classList.remove("drop"); if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files); });
  if (askMode === "fi") {
    prompt.placeholder = "Ask DINO";
    pic.hidden = true;
    modes.querySelectorAll<HTMLElement>('[role="tab"]').forEach(tab => tab.hidden = true);
  } else if (easy) prompt.placeholder = "Type your question";
  const foot = h("div", { className: "foot" }, easy ? "Tap the microphone to talk, or type and press the arrow." : room.startsWith("team:") ? "Team room: everyone here sees this chat." : "AIs can make mistakes. Check important code.");

  $("view").replaceChildren(h("div", { className: "chat" },
    h("div", { id: "feed", className: "feed" }),
    h("section", { className: "composer" }, modes, h("div", { className: "wrap" }, menu, box), foot), fileIn));
  (window as any).__prompt = prompt;
  (window as any).__send = send;
  renderChips();
  grow();
  loadFeed();
}

function emptyState(): HTMLElement {
  const flake = h("div"); flake.innerHTML = FLAKE;
  if (askMode === "fi") return h("div", { className: "empty" }, flake.firstElementChild!,
    h("h1", {}, FROSTIT ? "Ask DINO" : "Virgo Ask"),
    h("p", { className: "muted" }, "DINO answers from FrostWAIV lessons. No outside AI gets this question."),
    h("div", { className: "suggest" }, ...["Who are you?", "What is Frozen Intelligence?", "How do I make a study plan?"].map(q =>
      h("button", { onclick: () => { const input = $<HTMLTextAreaElement>("prompt"); input.value = q; input.dispatchEvent(new Event("input")); input.focus(); } }, q))),
    h("button", { className: "quiet", onclick: modelSheet }, "Choose a model"));
  if (me && !me.keys.length && !me.serverKeys.length) {
    const go = h("button", { className: "primary" }, "Connect an AI");
    go.onclick = settingsModal;
    return h("div", { className: "empty" }, flake.firstElementChild!, h("h1", {}, "Connect an external AI"),
      h("p", { className: "muted" }, "Paste one API key from Claude, GPT, Gemini or Grok. It takes about a minute, and each AI bills you directly."),
      h("div", { className: "suggest" }, go));
  }
  if (easy) return h("div", { className: "empty" }, flake.firstElementChild!, h("h1", {}, `Hi, I’m ${APP}. Ask me anything.`),
    h("p", { className: "muted" }, "Type below, or tap the microphone and talk."),
    h("div", { className: "suggest" }, ...EASY_SUGGESTIONS.map((t) => {
      const b = h("button", {}, t);
      b.onclick = () => { const p = (window as any).__prompt as HTMLTextAreaElement; p.value = t; p.focus(); p.dispatchEvent(new Event("input")); };
      return b;
    })));
  return h("div", { className: "empty" }, flake.firstElementChild!, h("h1", {}, intent === "build" ? `What should ${APP} build?` : `Ask ${APP}`),
    h("p", { className: "muted" }, `${modelSummary()} ${askMode === "solo" ? "is" : "are"} on it. Slide out the menu on the left to switch systems.`),
    h("div", { className: "suggest" }, ...SUGGESTIONS.map((t) => {
      const b = h("button", {}, t);
      b.onclick = () => { const p = (window as any).__prompt as HTMLTextAreaElement; p.value = t.replace("…", " "); p.focus(); p.dispatchEvent(new Event("input")); };
      return b;
    })));
}

function thinkingTurn(a: NonNullable<typeof lastAsk>): HTMLElement {
  return h("div", { id: "thinking", style: "display:flex;flex-direction:column;gap:10px" },
    h("div", { className: "turn-q" }, a.prompt, a.attachments.length ? h("div", { className: "atts" }, ...a.attachments.map((f) => h("span", { className: "chip" }, f.name))) : null),
    h("div", { className: "turn-a" }, ...a.providers.map((p) => {
      const pr = PROVIDERS.find((x) => x.id === p.id)!;
      return h("div", { className: "answer", style: `--c:${pr.color}` }, h("div", { className: "who" }, h("span", { className: "dot" }), pr.label, h("small", {}, "thinking…")), h("div", { className: "dots" }, h("i"), h("i"), h("i")));
    })));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Spoken = { label: string; text: string; review: boolean; final: boolean };
function emitAnswered(a: NonNullable<typeof lastAsk>, answers: Spoken[], error?: string) {
  dispatchEvent(new CustomEvent("fz:answered", { detail: { requestId: a.requestId, answers, error } }));
}

// ---------- FrostNoise check ----------
// The WAV is read and measured on this device. It is never uploaded.
function spectrumPicture(r: Report) {
  const W = 640, H = 220, top = Math.max(...r.spectrum.map((p) => p.db)), low = Math.min(...r.spectrum.map((p) => p.db)), span = Math.max(12, top - low);
  const step = W / r.spectrum.length;
  const bars = r.spectrum.map((p, i) => {
    const tall = 12 + (H - 40) * (p.db - low) / span;
    return `<rect x="${i * step + 2}" y="${H - 28 - tall}" width="${step - 4}" height="${tall}" rx="3" fill="#0077cc"/>`;
  }).join("");
  const label = (x: number, text: string, anchor: string) => `<text x="${x}" y="${H - 6}" font-size="20" fill="#10202e" text-anchor="${anchor}">${text}</text>`;
  const box = h("div", { className: "noise-spectrum", role: "img", "aria-label": "Noise level from low to high pitch" });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}">${bars}${label(4, "Low pitch", "start")}${label(W - 4, "High pitch", "end")}</svg>`;
  return box;
}
function frostNoiseModal() {
  const file = h("input", { type: "file", accept: ".wav,audio/wav,audio/x-wav", hidden: true });
  const pick = h("button", { type: "button", className: "primary" }, "Choose a WAV");
  const out = h("div", { className: "noise-result", "aria-live": "polite" });
  pick.onclick = () => file.click();
  file.onchange = async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    if (f.size > 150_000_000) return toast("Use a WAV under 150 MB.", true);
    pick.disabled = true;
    out.replaceChildren(h("p", {}, "DINO is listening to the spectrum…"));
    try {
      const r = await analyse(readWav(await f.arrayBuffer()), () => new Promise((ok) => setTimeout(ok)));
      const say = describe(r), aloud = h("button", { type: "button" }, "Read it to me");
      aloud.onclick = () => { speechSynthesis.cancel(); void speak("DINO", [say.title, ...say.lines].join(". ")); };
      out.replaceChildren(h("h3", {}, say.title), h("p", { className: "small" }, f.name),
        ...(r.distance !== null ? [spectrumPicture(r)] : []), h("ul", {}, ...say.lines.map((x) => h("li", {}, x))),
        ...("speechSynthesis" in window ? [aloud] : []));
    } catch (e: any) { out.replaceChildren(h("p", {}, e?.message ?? "DINO couldn't read that WAV.")); }
    finally { pick.disabled = false; }
  };
  modal(h("h2", {}, "Is it FrostNoise?"), h("p", {}, "Pick a WAV and DINO checks its spectrum. The file stays on this device."), file, pick, out);
}

// ---------- live voice conference ----------
// Talk to the team: the browser turns your speech into text, the picked AIs answer
// (side by side, admin review or a pass-off chain), and each answer is read out in
// its own voice. Hands-free keeps the floor going round until you press Stop.
const VOICE_PITCH: Record<string, number> = { Claude: 1, GPT: 0.9, Grok: 0.8, Gemini: 1.15, Muse: 1.25 };
function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " (code is on screen) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*_>|~]+/g, " ")
    .replace(/https?:\/\/\S+/g, " a link ")
    .replace(/\s+/g, " ")
    .trim();
}
function speak(label: string, text: string): Promise<void> {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith((navigator.language || "en").slice(0, 2)));
    const idx = PROVIDERS.findIndex((p) => p.label === label);
    const u = new SpeechSynthesisUtterance(`${label}. ${speakable(text)}`);
    if (voices.length) u.voice = voices[Math.max(0, idx) % voices.length];
    u.pitch = VOICE_PITCH[label] ?? 1;
    u.rate = 1.05;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

function voiceConference() {
  const SR: any = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR || !("speechSynthesis" in window)) {
    return modal(h("h2", {}, "Live voice conference"), h("p", {}, `This browser can't do live speech yet. Open ${APP} in Chrome or Edge (Android, Windows, Mac) or Safari on a recent iPhone.`));
  }
  let live = true;
  let rec: any = null;
  const status = h("p", { className: "voice-status" }, "Tap the mic and start talking.");
  const heard = h("p", { className: "voice-heard muted" }, "");
  const mic = h("button", { type: "button", className: "voice-mic", "aria-label": "Talk" });
  mic.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  const hands = h("input", { type: "checkbox", checked: localStorage.getItem("fz_handsfree") !== "0" });
  hands.onchange = () => localStorage.setItem("fz_handsfree", hands.checked ? "1" : "0");
  const stop = h("button", { type: "button", className: "danger" }, "End conference");
  const who = h("p", { className: "small muted" }, `On the call: ${modelSummary()}.`);

  const setState = (s: "idle" | "listening" | "thinking" | "speaking", text: string) => { mic.dataset.state = s; status.textContent = text; };
  const listen = () => {
    if (!live) return;
    speechSynthesis.cancel();
    rec = new SR();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = "";
    rec.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else interim += e.results[i][0].transcript;
      }
      heard.textContent = (finalText + " " + interim).trim();
    };
    rec.onerror = (e: any) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") setState("idle", "Microphone access is off. Allow the mic for this site, then tap again."); };
    rec.onend = () => {
      rec = null;
      const text = finalText.trim();
      if (!live) return;
      if (!text) return setState("idle", "Didn't catch that. Tap the mic to talk.");
      setState("thinking", `Asking ${modelSummary()}…`);
      const p = (window as any).__prompt as HTMLTextAreaElement;
      p.value = text;
      p.dispatchEvent(new Event("input"));
      ((window as any).__send as HTMLButtonElement).click();
    };
    setState("listening", "Listening…");
    heard.textContent = "";
    rec.start();
  };
  const onAnswered = async (e: Event) => {
    if (!live) return;
    const { answers, error } = (e as CustomEvent).detail as { answers: Spoken[]; error?: string };
    if (error) { setState("idle", error); return; }
    // The final word first: the admins' verdict, or the last step of a pass-off chain.
    const final = answers.filter((x) => x.review || x.final);
    const queue = final.length ? final : answers;
    for (const x of queue) {
      if (!live) return;
      setState("speaking", `${x.label} is speaking…`);
      await speak(x.label, x.text);
    }
    if (!live) return;
    if (hands.checked) listen(); else setState("idle", "Tap the mic to talk again.");
  };
  addEventListener("fz:answered", onAnswered);
  mic.onclick = () => { if (rec) rec.stop(); else listen(); };
  const end = () => {
    live = false;
    try { rec?.abort(); } catch {}
    speechSynthesis.cancel();
    removeEventListener("fz:answered", onAnswered);
  };
  stop.onclick = () => { end(); closeModal(); };
  ($("modal") as HTMLDialogElement).addEventListener("close", end, { once: true });
  speechSynthesis.getVoices(); // starts loading voices on some browsers
  modal(h("h2", {}, "Live voice conference"), who, h("div", { className: "voice-stage" }, mic, status, heard),
    h("label", { className: "check" }, hands, h("span", {}, "Hands-free: listen again after the answers are read out")),
    h("p", { className: "small muted" }, "Answers also appear in the chat. Speech is turned into text by your browser."),
    stop);
}

/** Resolves once every picked model's answer for this question is saved (checked from 10 s on). */
async function answersSaved(a: NonNullable<typeof lastAsk>, askRoom: string, stop: AbortSignal): Promise<void> {
  await sleep(10_000);
  for (let i = 0; i < 120 && !stop.aborted && room === askRoom; i++) {
    if (document.visibilityState === "visible") {
      try {
        const { posts } = await api<{ posts: any[] }>(`/api/posts?room=${encodeURIComponent(askRoom)}`);
        const got = posts.filter((p) => p.request_id === a.requestId && (p.kind === "answer" || p.kind === "pass")).length;
        const reviews = posts.filter((p) => p.request_id === a.requestId + ":review").length;
        const required = a.crossReview && a.providers.length > 1
          ? teamReviewers(a.providers.map(p => p.id), a.admins).ids.length : 0;
        if (got >= Math.max(1, a.providers.length) && reviews >= required) return;
      } catch { /* offline for a moment: keep watching */ }
    }
    await sleep(4_000);
  }
  return new Promise(() => {}); // give up quietly; the request itself may still finish
}

async function runAsk(a: NonNullable<typeof lastAsk>, btn: HTMLButtonElement | null, done: () => void, retry = false) {
  if (btn) btn.disabled = true;
  const feed = $("feed");
  if (feed && !retry) { feed.querySelector(".empty")?.remove(); feed.append(thinkingTurn(a)); feed.lastElementChild?.scrollIntoView({ block: "end", behavior: "smooth" }); }
  const askRoom = room;
  const stop = new AbortController();
  try {
    const askP = api<{ results: any[]; reviews: any[]; governor?: { omitted: number; level: string; output: number }; frozen?: { by: string; reason: string; picked: ProviderId[] } }>("/api/ask", {
      body: { room, governor, prompt: a.prompt, requestId: a.requestId, providers: a.providers, crossReview: a.crossReview, retry, mode: a.mode ?? (askMode === "team" ? "team" : askMode), waiv: a.waiv, admins: a.admins, intent: a.intent, attachments: a.attachments.map(({ name, mime, data }) => ({ name, mime, data })) },
    });
    // Phones often drop a long request when the screen locks or the app is switched,
    // which used to leave "thinking…" forever even though the answers were saved.
    // So also watch the saved answers, and show them as soon as they're all there.
    const r = await Promise.race([askP, answersSaved(a, askRoom, stop.signal).then(() => null)]);
    if (room !== askRoom) return;
    if (lastAsk === a) lastAsk = null;
    done();
    if (r) {
      if (r.frozen && !retry) toast(`Frozen AI sent this to ${r.frozen.picked.map((id) => PROVIDERS.find((p) => p.id === id)?.label ?? id).join(" and ")} (${r.frozen.reason}).`);
      if (r.governor?.omitted) toast(`API governor · ${r.governor.omitted} earlier messages omitted. Choose Full to include more history.`);
      await loadFeed(r.results.filter((x) => !x.ok), a);
      emitAnswered(a, [...r.results, ...r.reviews].filter((x) => x.ok).map((x) => ({ label: x.label ?? (x.provider === "frostwaiv" ? "FrostWAIV" : PROVIDERS.find((p) => p.id === x.provider)?.label ?? x.provider), text: x.text, review: r.reviews.includes(x), final: a.mode === "chain" && x === r.results[r.results.length - 1] })));
    } else {
      if (room === askRoom) await loadFeed([], a);
      try {
        const { posts } = await api<{ posts: any[] }>(`/api/posts?room=${encodeURIComponent(askRoom)}`);
        const mine = posts.filter((p) => p.request_id === a.requestId && p.kind !== "question");
        emitAnswered(a, mine.map((p, i) => ({ label: p.author, text: p.body, review: p.kind === "review", final: p.kind === "pass" && i === mine.length - 1 })));
      } catch { emitAnswered(a, []); }
      askP.then((late) => { if (room === askRoom) loadFeed(late.results.filter((x) => !x.ok), a); }).catch(() => {});
    }
    me = await api<Me>("/api/me");
    renderNav();
  } catch (e: any) {
    if (room !== askRoom) return;
    document.getElementById("thinking")?.remove();
    emitAnswered(a, [], e.message);
    toast(e.message, true);
    if (e.code === "upgrade_required") planModal();
  } finally {
    stop.abort();
    if (btn) btn.disabled = btn.classList.contains("send") && !$<HTMLTextAreaElement>("prompt")?.value.trim();
  }
}

function attachmentView(list: any[]): HTMLElement | null {
  if (!list.length) return null;
  return h("div", { className: "atts" }, ...list.map((f) =>
    f.kind === "image"
      ? h("a", { href: `/api/file/${f.id}`, target: "_blank", rel: "noopener", className: f.name.startsWith("generated-") ? "thumb gen" : "thumb", title: f.name }, h("img", { src: `/api/file/${f.id}`, alt: f.name, loading: "lazy" }))
      : h("a", { href: `/api/file/${f.id}`, target: "_blank", rel: "noopener", className: "chip" }, h("span", { className: "ext" }, (f.name.split(".").pop() ?? "txt").slice(0, 4)), h("span", { className: "nm" }, f.name))));
}

/** One answer, or tabs when several AIs answered the same question. */
function answersView(items: HTMLElement[], labels: { label: string; color: string }[]): HTMLElement {
  if (items.length <= 1) return h("div", { className: "turn-a" }, ...items);
  // The admins' final word opens first; the team's individual answers sit in the other tabs.
  const order = items.map((_, i) => i).sort((a, b) => Number(items[b].classList.contains("verdict")) - Number(items[a].classList.contains("verdict")));
  items = order.map((i) => items[i]); labels = order.map((i) => labels[i]);
  // In a pass-off chain the tabs stay in step order and the last step's answer opens first.
  let open = 0;
  items.forEach((el, i) => { if (el.classList.contains("final")) open = i; });
  const panes = items.map((el, i) => { el.hidden = i !== open; return el; });
  const tabs = h("div", { className: "tabs", role: "tablist" }, ...labels.map((l, i) => {
    const b = h("button", { role: "tab", "aria-selected": String(i === open), style: `--c:${l.color}` }, l.label);
    b.onclick = () => {
      tabs.querySelectorAll("button").forEach((x, k) => x.setAttribute("aria-selected", String(k === i)));
      panes.forEach((p, k) => (p.hidden = k !== i));
    };
    return b;
  }));
  return h("div", { className: "turn-a" }, tabs, ...panes);
}

/** 👍 / 👎 on one AI's answer. Frozen AI learns from these which AI suits which kind of question, for this person only. */
function voteButtons(a: any): HTMLElement[] {
  if (!a.id || (a.kind !== "answer" && a.kind !== "pass") || !PROVIDERS.some((p) => p.id === a.provider)) return [];
  const send = async (vote: "up" | "down", b: HTMLButtonElement, other: HTMLButtonElement) => {
    b.disabled = other.disabled = true;
    try {
      await api("/api/frozen/vote", { body: { postId: a.id, vote } });
      b.setAttribute("aria-pressed", "true"); other.setAttribute("aria-pressed", "false");
      toast(vote === "up" ? `Frozen AI will lean on ${a.author} more for questions like this.` : `Frozen AI will lean on ${a.author} less for questions like this.`);
    } catch (e: any) { toast(e.message, true); } finally { b.disabled = other.disabled = false; }
  };
  const up = h("button", { type: "button", title: "Good answer", "aria-label": `Good answer from ${a.author}`, "aria-pressed": "false" }, "👍");
  const down = h("button", { type: "button", title: "Not this one", "aria-label": `Not a good answer from ${a.author}`, "aria-pressed": "false" }, "👎");
  up.onclick = () => send("up", up, down);
  down.onclick = () => send("down", down, up);
  return [up, down];
}

async function loadFeed(failures: any[] = [], ask: typeof lastAsk = null) {
  const feed = $("feed");
  if (!feed) return;
  let posts: any[] = [], attachments: any[] = [];
  try { ({ posts, attachments = [] } = await api<{ posts: any[]; attachments: any[] }>(`/api/posts?room=${encodeURIComponent(room)}`)); }
  catch (e: any) { feed.replaceChildren(h("p", { className: "bad" }, e.message)); return; }
  const groups: { q?: any; answers: any[] }[] = [];
  for (const p of posts) {
    if (p.kind === "question" || !groups.length) groups.push({ q: p.kind === "question" ? p : undefined, answers: p.kind === "question" ? [] : [p] });
    else if (p.request_id && p.kind !== "paste") {
      const id = p.request_id.replace(/:review$/, "");
      const group = groups.find((g) => g.q?.owner === p.owner && g.q.request_id === id);
      if (group) group.answers.push(p);
      else groups.push({ answers: [p] });
    }
    else groups[groups.length - 1].answers.push(p);
  }
  if (!groups.length) { feed.replaceChildren(emptyState()); return; }
  feed.replaceChildren(...groups.map((g) => {
    const last = ask && g.q?.request_id === ask.requestId;
    const labels: { label: string; color: string }[] = [];
    const passes = g.answers.filter((a) => a.kind === "pass");
    const items = g.answers.map((a) => {
      const merged = a.kind === "review" && isFrozenLabel(a.author);
      const verdict = a.kind === "review" && (merged || isAdminLabel(a.author));
      const step = a.kind === "pass" ? passes.indexOf(a) + 1 : 0;
      const label = step ? `${step}. ${a.author}${step === passes.length ? " ✓" : ""}` : merged ? `❄ ${a.author}` : a.kind === "review" ? (verdict ? `${a.author} verdict` : `${a.author} review`) : a.author;
      const color = LABEL_COLOR[a.author] ?? LABEL_COLOR[a.author.split(" · ")[0]] ?? "var(--ice)";
      labels.push({ label, color });
      const copy = h("button", { type: "button" }, "Copy");
      copy.onclick = () => copyText(a.body);
      return h("div", { className: "answer" + (a.kind === "review" ? " review" : "") + (verdict ? " verdict" : "") + (step && step === passes.length ? " final" : ""), style: `--c:${color}` },
        h("div", { className: "who" }, h("span", { className: "dot" }), label, merged ? h("em", { className: "admin" }, "best of all") : verdict ? h("em", { className: "admin" }, "final word") : step ? h("em", { className: "admin" }, step === passes.length ? "final answer" : `step ${step} of ${passes.length}`) : a.kind !== "review" && isAdminLabel(a.author) ? h("em", { className: "admin" }, "admin") : null, h("small", {}, a.model ?? "")),
        ...renderText(a.body), h("div", { className: "actions" }, copy, ...voteButtons(a)));
    });
    if (last) for (const f of failures) {
      const pr = PROVIDERS.find((p) => p.id === f.provider);
      const retry = h("button", { className: "danger tiny", style: "margin-top:6px" }, "Retry");
      retry.onclick = () => runAsk(ask!.mode === "chain" || ask!.mode === "runner" ? ask! : { ...ask!, providers: ask!.providers.filter((p) => p.id === f.provider), crossReview: false, ...(ask!.mode === "frozen" ? { mode: "team" as const } : {}) }, retry, () => {}, true);
      labels.push({ label: `${f.label ?? pr?.label ?? f.provider} ⚠`, color: "var(--red)" });
      items.push(h("div", { className: "answer fail" }, h("div", { className: "who" }, `${f.label ?? pr?.label ?? f.provider} couldn't answer`), h("div", { className: "txt" }, h("p", {}, ...inline(f.message))), retry));
    }
    const files = g.q ? attachments.filter((f) => f.request_id === g.q.request_id && f.owner === g.q.owner) : [];
    return h("div", { style: "display:flex;flex-direction:column;gap:10px" },
      g.q ? h("div", { className: "turn-q" }, room.startsWith("team:") ? h("span", { className: "who" }, g.q.ownerName ?? "") : null, g.q.body, attachmentView(files)) : null,
      items.length ? answersView(items, labels) : null);
  }));
  feed.lastElementChild?.scrollIntoView({ block: "end" });
}

// ---------- modals ----------
function settingsModal() {
  const after = async (r: { provider: ProviderId; label: string; models: string[] }) => {
    modelCache[r.provider] = r.models.sort();
    enabled[r.provider] = true; localStorage.setItem("fz_enabled", JSON.stringify(enabled));
    toast(`${r.label} is connected. ${r.models.length} models are ready.`);
    me = await api<Me>("/api/me"); settingsModal(); rerender();
  };

  // 1. Paste any key: we work out which AI it's for.
  const quick = h("input", { type: "password", placeholder: "Paste an API key from any AI", autocomplete: "off", spellcheck: false, "aria-label": "API key" });
  const hint = h("p", { className: "small muted", style: "margin:6px 0 0" }, "Claude, GPT, Gemini and Grok keys are recognised automatically.");
  const quickSave = h("button", { className: "primary", disabled: true }, "Connect");
  quick.oninput = () => {
    const k = cleanKey(quick.value);
    const p = detectProvider(k);
    if (/^(?:fk_|fi_v1_)/i.test(k)) {
      quickSave.disabled = true;
      quick.value = "";
      hint.textContent = "Choose Ask DINO above. Virgo credentials do not belong in an external provider’s key field.";
      return;
    }
    quickSave.disabled = k.length < 10;
    hint.textContent = !k ? "Claude, GPT, Gemini and Grok keys are recognised automatically."
      : p ? `Looks like a ${KEY_GUIDE[p].label} key.` : "We can't tell which AI this is for. Paste it in that AI's box below.";
    hint.className = "small " + (p ? "ok" : "muted");
  };
  quickSave.onclick = async () => {
    quickSave.disabled = true; quickSave.textContent = "Checking…";
    try { const r = await api<{ provider: ProviderId; label: string; models: string[] }>("/api/keys/auto", { body: { key: quick.value } }); quick.value = ""; await after(r); }
    catch (e: any) { hint.textContent = e.message; hint.className = "small bad"; }
    finally { quickSave.textContent = "Connect"; quickSave.disabled = !quick.value; }
  };

  // 2. One row per AI: where to get a key, plain steps, and a box for it.
  const rows = PROVIDERS.map((p) => {
    const g = KEY_GUIDE[p.id];
    const has = me!.keys.includes(p.id);
    const input = h("input", { type: "password", placeholder: has ? "Connected. Paste a new key to replace it." : `Paste your ${p.label} key`, autocomplete: "off", spellcheck: false });
    const msg = h("p", { className: "small muted", style: "margin:6px 0 0" });
    const save = h("button", { className: "primary" }, has ? "Replace" : "Connect");
    const del = h("button", { className: "danger", hidden: !has }, "Remove");
    save.onclick = async () => {
      save.disabled = true;
      try { const r = await api<{ provider: ProviderId; label: string; models: string[] }>(`/api/keys/${p.id}`, { method: "PUT", body: { key: input.value } }); input.value = ""; await after(r); }
      catch (e: any) { msg.textContent = e.message; msg.className = "small bad"; }
      finally { save.disabled = false; }
    };
    del.onclick = async () => { await api(`/api/keys/${p.id}`, { method: "DELETE" }); delete modelCache[p.id]; me = await api<Me>("/api/me"); settingsModal(); rerender(); };
    const open = Object.assign(h("a", { href: g.url, target: "_blank", rel: "noopener", className: "badge", style: "text-decoration:none;display:inline-block" }, `Get a key at ${g.site} ↗`), {});
    const steps = h("details", { open: !has && !me!.keys.length && p.id === "gemini" },
      h("summary", { className: "small" }, "How to get one"),
      h("ol", { className: "small", style: "margin:6px 0 0;padding-left:20px" },
        h("li", {}, "Tap ", h("b", {}, `Get a key at ${g.site}`), " and sign in."),
        h("li", {}, "Create a new API key and copy it."),
        h("li", {}, "Come back here, paste it in the box and tap ", h("b", {}, "Connect"), ".")),
      h("p", { className: "small muted", style: "margin:6px 0 0" }, g.note));
    return h("div", { className: "prov", style: `--c:${p.color};margin-bottom:10px` },
      h("header", {}, p.label, has ? h("small", { className: "ok" }, "connected ✓") : null),
      h("div", { style: "margin:6px 0" }, open), steps, input,
      h("div", { className: "row", style: "margin-top:8px;align-items:center;flex-wrap:wrap" }, save, del), msg);
  });
  const conn = h("div", { id: "connectors" }, h("p", { className: "small muted" }, "Loading connectors…"));
  modal(h("h2", {}, "Connect your AIs"),
    fiPanel(),
    h("p", { className: "small muted" }, "Optional providers bill you directly. Paste only their API keys below."),
    h("div", { className: "prov", style: "--c:var(--cyan);margin-bottom:14px" }, h("header", {}, "Quick connect"), quick, hint, h("div", { style: "margin-top:8px" }, quickSave)),
    ...rows, conn);
  renderConnectors(conn);
}

interface ConnectorList { connectors: { name: string; url: string; hasToken: boolean }[]; presets: { name: string; label: string; url: string; tokenHelp: string }[]; max: number }
async function renderConnectors(box: HTMLElement) {
  let d: ConnectorList;
  try { d = await api<ConnectorList>("/api/connectors"); } catch (e: any) { box.replaceChildren(h("p", { className: "small bad" }, e.message)); return; }
  const name = h("input", { placeholder: "Name, like stripe", autocomplete: "off", maxLength: 32 });
  const url = h("input", { placeholder: "https://… server address", autocomplete: "off", inputMode: "url" });
  const token = h("input", { type: "password", placeholder: "Token (if the server needs one)", autocomplete: "off" });
  const help = h("p", { className: "small muted", style: "margin:6px 0 0" });
  const add = h("button", { className: "primary" }, "Add connector");
  add.onclick = async () => {
    add.disabled = true;
    try {
      await api(`/api/connectors/${encodeURIComponent(name.value.trim().toLowerCase())}`, { method: "PUT", body: { url: url.value.trim(), token: token.value.trim() } });
      toast(`${name.value.trim()} connected. Claude and GPT can use it now.`);
      renderConnectors(box);
    } catch (e: any) { toast(e.message, true); } finally { add.disabled = false; }
  };
  const presets = h("div", { className: "chips-row" }, ...d.presets.map((p) => {
    const b = h("button", { type: "button", className: "tiny" }, `+ ${p.label}`);
    b.onclick = () => { name.value = p.name; url.value = p.url; help.textContent = p.tokenHelp; token.focus(); };
    return b;
  }));
  const list = d.connectors.map((c) => {
    const rm = h("button", { className: "danger tiny" }, "Remove");
    rm.onclick = async () => { await api(`/api/connectors/${encodeURIComponent(c.name)}`, { method: "DELETE" }); renderConnectors(box); };
    return h("div", { className: "conn-row" }, h("div", {}, h("b", {}, c.name), h("div", { className: "small muted mono" }, c.url), c.hasToken ? h("small", { className: "ok" }, "token saved") : null), rm);
  });
  box.replaceChildren(
    h("h3", { style: "margin:18px 0 4px" }, "Connectors (plugins)"),
    h("p", { className: "small muted", style: "margin:0 0 8px" }, "Connect tools like Stripe or GitHub. Claude and GPT can then look things up and take actions there for you, using your token. Give each token only the access you want the AIs to have."),
    ...list,
    d.connectors.length < d.max ? h("div", { className: "prov", style: "--c:var(--ice)" }, presets, name, url, token, help, h("div", { className: "row", style: "margin-top:8px" }, add)) : h("p", { className: "small muted" }, `That's the limit of ${d.max} connectors.`));
}

function planModal() {
  const p = me!.plans;
  const row = (label: string, f: (x: any) => string) => h("tr", {}, h("td", {}, label), h("td", {}, f(p.free)), h("td", {}, f(p.light)), h("td", {}, f(p.pro)));
  const yes = (b: boolean) => (b ? "✓" : "–");
  const action = h("div", { style: "margin-top:16px" });
  if (me!.owner) {
    const share = h("button", { className: "primary" }, "Share the Pro link");
    const link = `${location.origin}/pro`;
    share.onclick = async () => {
      try { if (navigator.share) await navigator.share({ title: `${APP} Pro`, text: `Five AIs in one chat. Get ${APP} Pro:`, url: link }); else { await copyText(link); toast("Pro link copied."); } } catch { /* share sheet closed */ }
    };
    action.append(h("p", {}, "You're the owner, so you have no limits and are never charged."), share,
      h("p", { className: "small muted" }, `${link} opens ${APP} and takes people to Pro after they sign in, so their payment is linked to their account.`));
  }
  else if (me!.plan.id !== "free" || (me!.subscription?.provider === "stripe" && me!.subscription.status !== "canceled")) {
    const sub = me!.subscription;
    action.append(h("p", {}, me!.plan.id === "free" ? "Check the status of your existing Stripe subscription before making another payment." : `You're on ${me!.plan.label}${sub ? ` until ${new Date(sub.current_period_end).toLocaleDateString()}` : ""}.${me!.plan.id === "light" ? " To move up to Pro, use Manage plan." : ""}`));
    const manage = h("button", {}, "Manage plan");
    manage.onclick = async () => { try { location.href = (await api<{ url: string }>("/api/billing/portal", { body: {} })).url; } catch (e: any) { toast(e.message, true); } };
    action.append(manage);
  } else if (me!.processors.includes("stripe")) {
    const buy = (plan: "light" | "pro") => {
      const b = h("button", { className: plan === "pro" ? "primary" : "" }, `Get ${p[plan].label}, ${money(p[plan].priceCents)}/month`);
      b.onclick = async () => { b.disabled = true; try { location.href = (await api<{ url: string }>("/api/billing/checkout", { body: { processor: "stripe", plan } })).url; } catch (e: any) { toast(e.message, true); b.disabled = false; } };
      return b;
    };
    const plans = (me!.stripePlans ?? ["pro"]).map(buy);
    action.append(h("div", { className: "row", style: "flex-wrap:wrap;gap:8px" }, ...plans), h("p", { className: "small muted" }, "Bring your own API keys. Model usage is billed separately by each provider. Cancel any time through Stripe."));
  } else action.append(h("p", { className: "muted" }, "Upgrades open soon."));
  modal(h("h2", {}, "Plans"),
    h("table", {}, h("tr", {}, h("th", {}), h("th", {}, "Free"), h("th", {}, `Light · ${money(p.light.priceCents)}/mo`), h("th", {}, `Pro · ${money(p.pro.priceCents)}/mo`)),
      row("Models per question", (x) => String(x.maxProvidersPerAsk)),
      row("Your own API keys", () => "✓"),
      row("Included model usage", (x) => (x.sponsoredCentsPerMonth ? `${money(x.sponsoredCentsPerMonth)}/mo` : "–")),
      row("Admin review", (x) => yes(x.crossReview)),
      row("Make images", (x) => yes(!!x.images)),
      row("Team rooms", (x) => (x.maxOwnedTeamRooms ? String(x.maxOwnedTeamRooms) : "Join only")),
      row("Questions per hour", (x) => String(x.asksPerHour)),
      row("History kept", (x) => (x.historyDays ? `${x.historyDays} days` : "Forever"))),
    action);
}

function pasteModal() {
  const source = h("input", { type: "text", placeholder: "Where it's from, e.g. ChatGPT", maxLength: 40 });
  const text = h("textarea", { placeholder: "Paste the answer here" });
  const save = h("button", { className: "primary" }, "Add to conversation");
  save.onclick = async () => {
    try { await api("/api/paste", { body: { room, source: source.value, text: text.value } }); closeModal(); loadFeed(); }
    catch (e: any) { toast(e.message, true); }
  };
  modal(h("h2", {}, "Paste an answer"), h("p", { className: "small muted" }, "Paste mode lets you bring in answers from any AI you use, so the others can build on them."), h("label", {}, "Source"), source, h("label", {}, "Answer"), text, h("div", { style: "margin-top:12px" }, save));
}

async function roomsModal() {
  const { rooms } = await api<{ rooms: { id: string; name: string; repo: string; role: string }[] }>("/api/rooms");
  const name = h("input", { type: "text", placeholder: "Room name", maxLength: 60 });
  const repo = h("input", { type: "text", placeholder: "GitHub repo (optional), e.g. FrosTether/FrostAIGPT", maxLength: 120 });
  const create = h("button", { className: "primary" }, "Create team room");
  create.onclick = async () => {
    try { const r = await api<{ room: { id: string } }>("/api/rooms", { body: { name: name.value, repo: repo.value } }); closeModal(); openRoom(`team:${r.room.id}`); }
    catch (e: any) { toast(e.message, true); if (e.code === "upgrade_required") planModal(); }
  };
  const list = rooms.map((r) => {
    const inv = h("button", {}, "Invites");
    inv.onclick = async () => {
      invitesModal(r.id, r.name);
    };
    const members = h("button", { className: "ghost" }, "Members");
    members.onclick = async () => {
      const { members: ms } = await api<{ members: any[] }>(`/api/rooms/${r.id}/members`);
      modal(h("h2", {}, r.name), h("table", {}, ...ms.map((m) => {
        const rm = h("button", { className: "danger", hidden: r.role !== "owner" || m.role === "owner" || !!m.revoked }, "Remove");
        rm.onclick = async () => { await api(`/api/rooms/${r.id}/revoke`, { body: { userId: m.user_id } }); members.click(); };
        return h("tr", {}, h("td", {}, m.name ?? m.user_id), h("td", {}, m.revoked ? "removed" : m.role), h("td", {}, rm));
      })));
    };
    return h("tr", {}, h("td", {}, r.name, h("div", { className: "small muted" }, r.repo || "")), h("td", {}, r.role), h("td", {}, r.role === "owner" ? inv : null, " ", members));
  });
  modal(h("h2", {}, "Team rooms"),
    rooms.length ? h("table", {}, ...list) : h("p", { className: "muted" }, "You're not in any team rooms yet."),
    h("h3", {}, "New team room"), h("p", { className: "small muted" }, me!.plan.maxOwnedTeamRooms ? "Everyone in a room shares one conversation with the AI team." : "Creating team rooms is a Pro feature. You can still join rooms you're invited to."),
    name, h("div", { style: "height:8px" }), repo, h("div", { style: "margin-top:10px" }, create));
}

function showInvite(token: string, uses = 1, back?: () => void) {
  const link = `${location.origin}/#invite=${token}`;
  const input = h("input", { type: "text", value: link, readOnly: true });
  const copy = h("button", { className: "primary" }, "Copy link");
  copy.onclick = () => navigator.clipboard.writeText(link).then(() => toast("Invite link copied."));
  const done = h("button", { className: "ghost" }, "Back to invites");
  done.onclick = () => back?.();
  modal(h("h2", {}, "Invite link"),
    h("p", { className: "small muted" }, uses > 1 ? `${uses} people can join with this link, and it expires in 7 days. This is the only time it's shown, so copy it now.` : "Works once and expires in 7 days. This is the only time it's shown, so copy it now."),
    input, h("div", { className: "row", style: "margin-top:10px" }, copy, back ? done : null));
}

/** Your invites: make a link for 1 to 100 people, see who joined with each, and revoke any. */
async function invitesModal(roomId?: string, roomName?: string) {
  const uses = h("select", { "aria-label": "How many people" }, ...[1, 5, 10, 25, 50, 100].map((n) => h("option", { value: String(n) }, n === 1 ? "1 person" : `${n} people`)));
  const who = h("input", { type: "text", placeholder: "Who it's for (name)", maxLength: 40, "aria-label": "Who the invite is for" });
  const make = h("button", { className: "primary" }, "Make invite link");
  make.onclick = async () => {
    try {
      const n = Number(uses.value);
      const t = await api<{ token: string }>("/api/invites", { body: { days: 7, uses: n, label: who.value.trim(), ...(roomId ? { roomId, role: "member" } : {}) } });
      showInvite(t.token, n, () => invitesModal(roomId, roomName));
    } catch (e: any) { toast(e.message, true); }
  };
  const list = h("div", { className: "invite-list" }, h("p", { className: "muted" }, "Loading…"));
  modal(h("h2", {}, roomName ? `Invites to ${roomName}` : "Invites"),
    h("p", { className: "small muted" }, roomName ? "People who join with a link get into this team room." : `People who join with a link get access to ${APP}.`),
    who, h("div", { className: "row" }, uses, make), h("h3", {}, "Your invite links"), list);
  try {
    const { invites } = await api<{ invites: { id: string; roomId: string | null; roomName: string | null; expires: number; revoked: boolean; maxUses: number; uses: number; label: string; joined: string }[] }>("/api/invites");
    const mine = invites.filter((i) => (roomId ? i.roomId === roomId : true));
    if (!mine.length) { list.replaceChildren(h("p", { className: "muted" }, "No invite links yet.")); return; }
    list.replaceChildren(...mine.map((i) => {
      const state = i.revoked ? "revoked" : i.uses >= i.maxUses ? "all used" : i.expires <= Date.now() ? "expired" : `expires ${new Date(i.expires).toLocaleDateString()}`;
      const off = h("button", { className: "danger", hidden: i.revoked || i.uses >= i.maxUses || i.expires <= Date.now() }, "Revoke");
      off.onclick = async () => { try { await api("/api/invites/revoke", { body: { id: i.id } }); invitesModal(roomId, roomName); } catch (e: any) { toast(e.message, true); } };
      return h("div", { className: "invite-row" },
        h("div", {}, i.label ? h("div", {}, h("strong", {}, i.label)) : null, h("strong", {}, `${i.uses} of ${i.maxUses} used`), " ", h("span", { className: "small muted" }, `${i.roomName ? i.roomName + " · " : ""}${state}`),
          i.joined ? h("div", { className: "small muted" }, `Joined: ${i.joined}`) : null),
        off);
    }));
  } catch (e: any) { list.replaceChildren(h("p", { className: "muted" }, e.message)); }
}

function accessLogin() {
  return h("a", { className: "badge", href: "/api/admin/source/status?return=admin" }, "Continue through Cloudflare Access");
}

async function adminModal() {
  if (location.origin === VIRGO_ORIGIN) {
    location.assign(ADMIN_ORIGIN + "/chat#admin");
    return;
  }
  const data = await Promise.all([api<{ users: any[] }>("/api/admin/users"), api<{ events: any[] }>("/api/admin/audit")])
    .catch((e: ApiError) => {
      modal(h("h2", {}, "Virgo admin"), h("p", { role: "alert" }, e.message),
        e.code === "access_login" ? accessLogin() : h("button", { onclick: adminModal }, "Retry"));
      return null;
    });
  if (!data) return;
  const [{ users }, { events }] = data;
  const invite = h("button", { className: "primary" }, "Invites");
  invite.onclick = () => invitesModal();
  const rows = users.map((u) => {
    const active = u.membership === "active" || u.id === me!.user.id;
    const btn = u.id === me!.user.id ? h("span", { className: "small muted" }, "you") :
      h("button", { className: active ? "danger" : "primary" }, active ? "Revoke" : "Approve");
    if (btn instanceof HTMLButtonElement) btn.onclick = async () => { await api(`/api/admin/${active ? "revoke" : "approve"}`, { body: { userId: u.id } }); adminModal(); };
    return h("tr", {}, h("td", {}, u.name, h("div", { className: "mono small muted" }, u.id)), h("td", {}, active ? "member" : u.membership === "revoked" ? "revoked" : "waiting"), h("td", {}, btn));
  });
  const code = h("a", { className: "badge", href: "/admin" }, "Update code →");
  // FrostWAIV's lessons: a frostwaiv/1 pack, a list, or JSONL. No file filter, so Android can pick any file.
  const lessonFile = h("input", { type: "file", hidden: true });
  const lessons = h("button", {}, waivLessons ? `FrostWAIV lessons (${waivLessons})` : "Add FrostWAIV lessons");
  lessons.onclick = () => lessonFile.click();
  lessonFile.onchange = async () => {
    const f = lessonFile.files?.[0];
    if (!f) return;
    try {
      const r = await api<{ lessons: number }>("/api/admin/waiv", { body: { text: await f.text() } });
      waivLessons = r.lessons;
      toast(`FrostWAIV now answers from ${r.lessons} lessons.`);
      adminModal();
    } catch (e: any) { toast(e.message, true); }
  };
  modal(h("h2", {}, "Admin"), h("div", { className: "row" }, invite, lessons, lessonFile, code),
    h("h3", {}, "People"), h("table", {}, ...rows),
    h("h3", {}, "Recent activity"), h("table", {}, ...events.slice(0, 30).map((e) => h("tr", {}, h("td", { className: "small" }, new Date(e.created).toLocaleString()), h("td", {}, e.action), h("td", { className: "mono small" }, e.target ?? "")))));
}

// ---------- user portal ----------
// One page for the account: plan, usage, keys, billing, rooms. At /portal on every Finux
// address, and at / on the portal's own address (lib/portal.ts).
let appMode: "chat" | "portal" | "admin" = "chat";
function pickMode(): typeof appMode {
  const p = location.pathname;
  if (p === "/admin") return "admin";
  if (p === "/portal" || (p === "/" && isPortalHost(location.host))) return "portal";
  return "chat";
}
function rerender() { if (appMode === "portal") portalView(); else if (appMode === "admin" && me?.owner) sourceView(); else workspace(); }
const chatHref = () => (isPortalHost(location.host) ? "/chat" : "/");

function portalView() {
  appMode = "portal";
  chrome(false);
  const m = me!;
  const limit = m.plan.asksPerHour;
  const used = m.usage.asksLastHour;
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const sub = m.subscription;
  const btn = (label: string, fn: () => void, cls = "") => { const b = h("button", { type: "button", className: cls }, label); b.onclick = fn; return b; };
  const keyRow = PROVIDERS.map((p) => h("span", { className: "chip" }, h("span", { className: "nm" }, p.label), m.keys.includes(p.id) ? h("span", { className: "ok" }, "✓") : h("span", { className: "muted" }, "–")));
  $("view").replaceChildren(h("section", { className: "portal" },
    h("h1", {}, `Hi, ${m.user.name}`),
    h("p", { className: "muted" }, `Your ${APP} account in one place.`),
    h("div", { className: "portal-grid" },
      h("div", { className: "card" },
        h("h3", {}, "Account"),
        h("label", {}, "Account ID"), h("div", { className: "row" }, h("span", { className: "mono" }, m.user.id), copyBtn(m.user.id)),
        h("p", { className: "small muted" }, "Your sound key and passphrase are the only way in. Keep the file somewhere safe."),
      ),
      h("div", { className: "card" },
        h("h3", {}, "Plan"),
        h("p", {}, m.owner ? "Owner · no limits" : m.plan.label, sub && !m.owner && sub.status !== "canceled" ? h("span", { className: "small muted" }, ` · renews or ends ${new Date(sub.current_period_end).toLocaleDateString()}`) : null),
        btn(m.owner || m.plan.id === "pro" ? "Plans and billing" : "Upgrade to Pro", planModal, m.owner || m.plan.id === "pro" ? "" : "primary"),
      ),
      h("div", { className: "card" },
        h("h3", {}, "Usage"),
        limit ? h("p", {}, `${used} of ${limit} questions this hour`) : h("p", {}, `${used} questions this hour, no limit`),
        limit ? h("div", { className: "meter" }, h("i", { style: `width:${pct}%` })) : null,
        m.usage.sponsoredLimitCents ? h("p", { className: "small muted" }, `Included usage: ${money(m.usage.sponsoredSpentCents)} of ${money(m.usage.sponsoredLimitCents)} this month`) : null,
      ),
      h("div", { className: "card" },
        h("h3", {}, "API keys"),
        h("div", { className: "chips-row" }, h("span", { className: "chip" }, "FI · DINO ✓"), ...keyRow),
        h("div", { className: "row portal-actions" }, btn("Manage keys and connectors", settingsModal)),
      ),
    ),
    h("div", { className: "row portal-actions" },
      h("a", { className: "badge", href: chatHref() }, `Open ${APP} chat →`),
      btn("Team rooms", roomsModal),
      m.owner ? h("a", { className: "badge", href: "/frostbox" }, "FrostBox") : null,
      m.owner ? btn("People and invites", adminModal) : null,
      m.owner ? h("a", { className: "badge", href: "/admin" }, "Update code →") : null,
      btn("Sign out", signOut, "quiet"),
    ),
  ));
}

// ---------- owner source panel ----------
// Edits become a pull request on GitHub; FAM tests it; merging it deploys it.
// Writes need a fresh sound-key unlock, good for 15 minutes.
interface SrcFile { path: string; size: number; sha: string; editable: boolean }
interface Staged { path: string; content?: string; delete?: boolean; baseSha: string | null }
const src = { files: [] as SrcFile[], staged: new Map<string, Staged>(), open: null as null | { path: string; sha: string | null; content: string }, filter: "" };

async function unlockAdmin(): Promise<boolean> {
  return new Promise((resolve) => {
    const file = h("input", { type: "file", required: true }) /* no accept filter: Android grays out WAVs saved with an unknown type; openSoundKey checks the file */;
    const pass = h("input", { type: "password", autocomplete: "current-password", required: true });
    const go = h("button", { className: "primary", type: "submit" }, "Unlock for 15 minutes");
    const form = h("form", {}, h("label", {}, "Your sound key (.wav)"), file, h("label", {}, "Passphrase"), pass, h("div", { className: "row portal-actions" }, go));
    let done = false;
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!file.files?.[0]) return;
      go.disabled = true;
      try {
        const id = await openSoundKey(await file.files[0].arrayBuffer(), pass.value);
        pass.value = "";
        if (id.userId !== me!.user.id) throw new Error("That's a different sound key from the one signed in.");
        const ch = await api<{ challengeId: string; nonce: string }>("/api/auth/challenge", { body: { purpose: "admin" } });
        await api("/api/admin/unlock", { body: { challengeId: ch.challengeId, signature: await sign(id.signingKey, challengeMessage("admin", ch.challengeId, ch.nonce, location.host)) } });
        done = true; closeModal(); toast("Unlocked for 15 minutes."); resolve(true);
      } catch (err: any) { toast(err?.message ?? "Couldn't unlock.", true); go.disabled = false; }
    };
    modal(h("h2", {}, "Unlock code changes"),
      h("p", {}, "Changing Finux's code needs your sound key again, even though you're signed in."),
      form);
    ($("modal") as HTMLDialogElement).addEventListener("close", () => { if (!done) resolve(false); }, { once: true });
  });
}
/** Run a write; if the unlock lapsed, ask for the sound key and try once more. */
async function adminWrite<T>(path: string, payload: unknown): Promise<T> {
  try { return await api<T>(path, { body: payload }); }
  catch (e: any) {
    if (e instanceof ApiError && e.code === "locked" && (await unlockAdmin())) return api<T>(path, { body: payload });
    throw e;
  }
}

function checksBadge(state: string) {
  const text = { success: "checks passed", failure: "checks failed", pending: "checks running", none: "no checks yet" }[state] ?? state;
  return h("span", { className: "src-state " + state }, text);
}
function runBadge(r: any) {
  const s = r.status !== "completed" ? "pending" : r.conclusion === "success" ? "success" : "failure";
  return h("span", { className: "src-state " + s }, r.status !== "completed" ? r.status.replace("_", " ") : r.conclusion);
}

async function sourceView() {
  appMode = "admin";
  chrome(false);
  if (location.pathname !== "/admin") history.replaceState(null, "", "/admin");
  const view = $("view");
  view.replaceChildren(h("section", { className: "src" }, h("p", { className: "muted" }, "Loading your code from GitHub…")));
  let st: any;
  try { st = await api("/api/admin/source/status"); } catch (e: any) {
    view.replaceChildren(h("section", { className: "src" }, h("h1", {}, "Virgo admin"),
      h("p", { className: "bad", role: "alert" }, e.message),
      h("div", { className: "row portal-actions" },
        e.code === "access_login" ? accessLogin() : h("button", { onclick: sourceView }, "Retry GitHub"),
        h("button", { onclick: adminModal }, "People and invites"),
        h("a", { className: "badge", href: "/frostbox" }, "FrostBox"),
        h("a", { className: "badge", href: "/portal" }, "Account"),
        h("a", { className: "badge", href: chatHref() }, "Chat"))));
    return;
  }
  const top = h("div", { className: "row src-top" },
    h("h1", {}, "Update Finux's code"), h("span", { className: "spacer" }),
    st.unlockedUntil ? h("span", { className: "src-state success" }, `unlocked until ${new Date(st.unlockedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`) : h("span", { className: "src-state none" }, "locked"),
    (() => { const b = h("button", { type: "button", className: "quiet" }, st.unlockedUntil ? "Lock" : "Unlock"); b.onclick = async () => { if (st.unlockedUntil) await api("/api/admin/source/lock", { body: {} }); else await unlockAdmin(); sourceView(); }; return b; })(),
    h("a", { className: "badge", href: isPortalHost(location.host) ? "/" : "/portal" }, "Account"),
    h("a", { className: "badge", href: chatHref() }, "Chat"),
  );
  if (!st.configured) {
    view.replaceChildren(h("section", { className: "src" }, top, h("div", { className: "card" },
      h("h3", {}, "Connect GitHub first"),
      h("p", {}, `The panel needs a GitHub token for ${st.repo}. Add it in Cloudflare as a secret named GITHUB_TOKEN on the frozengpt Worker.`),
      h("p", { className: "small muted" }, "Make it a fine-grained token for that one repository, with Contents and Pull requests set to read and write, and Checks set to read."))));
    return;
  }
  const live = h("div", { className: "card" },
    h("h3", {}, "Live now"),
    h("p", {}, h("a", { href: st.head.url, target: "_blank", rel: "noopener" }, st.head.message || st.head.sha.slice(0, 7)), h("span", { className: "small muted" }, st.head.date ? ` · ${new Date(st.head.date).toLocaleString()}` : "")),
    st.runs.length ? h("table", {}, ...st.runs.map((r: any) => h("tr", {},
      h("td", {}, h("a", { href: r.url, target: "_blank", rel: "noopener" }, r.name)), h("td", {}, runBadge(r)),
      h("td", { className: "small muted" }, `${r.sha.slice(0, 7)} · ${new Date(r.created).toLocaleString()}`)))) : h("p", { className: "small muted" }, "No deploy runs yet."),
    h("p", { className: "small muted" }, `Every merge into ${st.branch} runs FAM, which tests, builds and deploys the site.`));

  const pulls = h("div", { className: "card" }, h("h3", {}, "Proposed changes"),
    st.pulls.length ? h("table", {}, ...st.pulls.map((p: any) => {
      const mergeBtn = h("button", { type: "button", className: "primary tiny", disabled: p.checks !== "success" || p.draft || p.fromFork }, "Merge");
      mergeBtn.onclick = () => confirmMerge(p);
      const closeBtn = h("button", { type: "button", className: "quiet tiny", disabled: p.fromFork }, "Close");
      closeBtn.onclick = async () => { closeBtn.disabled = true; try { await adminWrite("/api/admin/source/close", { number: p.number }); toast(`Closed #${p.number}.`); sourceView(); } catch (e: any) { toast(e.message, true); closeBtn.disabled = false; } };
      return h("tr", {}, h("td", {}, h("a", { href: p.url, target: "_blank", rel: "noopener" }, `#${p.number} ${p.title}`), p.draft ? h("span", { className: "small muted" }, " · draft") : null),
        h("td", {}, checksBadge(p.checks)), h("td", { className: "row" }, mergeBtn, closeBtn));
    })) : h("p", { className: "small muted" }, "Nothing waiting."));

  view.replaceChildren(h("section", { className: "src" }, top, live, pulls, editorCard()));
  if (!src.files.length) loadTree();
}

function confirmMerge(p: any) {
  const go = h("button", { className: "primary" }, `Merge #${p.number}`);
  go.onclick = async () => {
    go.disabled = true;
    try { await adminWrite("/api/admin/source/merge", { number: p.number, headSha: p.headSha }); closeModal(); toast(`Merged #${p.number}. FAM is deploying it now.`); src.files = []; sourceView(); }
    catch (e: any) { toast(e.message, true); go.disabled = false; }
  };
  modal(h("h2", {}, `Put #${p.number} live?`), h("p", {}, p.title),
    h("p", {}, "Merging updates Virgo on all its addresses in a few minutes. You can undo it later by proposing a change that reverts it."),
    h("div", { className: "row portal-actions" }, go));
}

async function loadTree() {
  try { src.files = (await api<{ files: SrcFile[] }>("/api/admin/source/tree")).files; renderFileList(); }
  catch (e: any) { toast(e.message, true); }
}
function renderFileList() {
  const box = document.querySelector<HTMLElement>(".src-files");
  if (!box) return;
  const q = src.filter.toLowerCase();
  const list = src.files.filter((f) => !q || f.path.toLowerCase().includes(q)).slice(0, 300);
  box.replaceChildren(...list.map((f) => {
    const b = h("button", { type: "button", className: (src.open?.path === f.path ? "on " : "") + (src.staged.has(f.path) ? "staged" : ""), disabled: !f.editable, title: f.editable ? f.path : "Edited on GitHub only" }, f.path);
    b.onclick = () => openSource(f.path);
    return b;
  }));
}
async function openSource(path: string) {
  const staged = src.staged.get(path);
  try {
    if (staged && !staged.delete) src.open = { path, sha: staged.baseSha, content: staged.content ?? "" };
    else { const f = await api<{ path: string; sha: string; content: string }>(`/api/admin/source/file?path=${encodeURIComponent(path)}`); src.open = { path: f.path, sha: f.sha, content: f.content }; }
    renderEditor(); renderFileList();
  } catch (e: any) { toast(e.message, true); }
}

function editorCard(): HTMLElement {
  const filter = h("input", { type: "search", placeholder: "Find a file, like src/app.ts", value: src.filter });
  filter.oninput = () => { src.filter = filter.value; renderFileList(); };
  const add = h("button", { type: "button" }, "New file");
  add.onclick = () => {
    const path = h("input", { type: "text", placeholder: "lib/new-file.ts" });
    const ok = h("button", { className: "primary" }, "Create");
    ok.onclick = () => {
      const p = path.value.trim().replace(/^\/+/, "");
      if (!p || p.split("/").includes("..") || p.startsWith(".github/")) return toast("Pick a path inside the repo, outside .github.", true);
      if (src.files.some((f) => f.path === p)) return toast("That file already exists. Open it from the list.", true);
      src.open = { path: p, sha: null, content: "" }; closeModal(); renderEditor();
    };
    modal(h("h2", {}, "New file"), h("label", {}, "Path"), path, h("div", { className: "row portal-actions" }, ok));
  };
  return h("div", { className: "card" }, h("h3", {}, "Edit files"),
    h("div", { className: "src-grid" },
      h("div", {}, h("div", { className: "row" }, filter, add), h("div", { className: "src-files" }, h("p", { className: "small muted" }, "Loading files…"))),
      h("div", { className: "src-editor" }, h("p", { className: "muted" }, "Pick a file to edit."))),
    h("div", { className: "src-staged" }));
}

function renderEditor() {
  const box = document.querySelector<HTMLElement>(".src-editor");
  if (!box || !src.open) return;
  const o = src.open;
  const area = h("textarea", { className: "code-edit", spellcheck: false, autocapitalize: "off", autocomplete: "off", wrap: "off" });
  area.value = o.content;
  area.onkeydown = (e: KeyboardEvent) => {
    if (e.key === "Tab" && !e.shiftKey) { e.preventDefault(); const s = area.selectionStart; area.setRangeText("  ", s, area.selectionEnd, "end"); }
  };
  const keep = h("button", { type: "button", className: "primary" }, "Keep this edit");
  keep.onclick = () => {
    src.staged.set(o.path, { path: o.path, content: area.value, baseSha: o.sha });
    o.content = area.value; renderStaged(); renderFileList(); toast(`${o.path} added to your change.`);
  };
  const del = h("button", { type: "button", className: "danger", disabled: !o.sha }, "Delete file");
  del.onclick = () => { if (!o.sha) return; src.staged.set(o.path, { path: o.path, delete: true, baseSha: o.sha }); src.open = null; box.replaceChildren(h("p", { className: "muted" }, "Pick a file to edit.")); renderStaged(); renderFileList(); };
  box.replaceChildren(h("div", { className: "row" }, h("span", { className: "mono" }, o.path), o.sha ? null : h("span", { className: "small muted" }, "new file")), area, h("div", { className: "row portal-actions" }, keep, del));
}

function renderStaged() {
  const box = document.querySelector<HTMLElement>(".src-staged");
  if (!box) return;
  if (!src.staged.size) { box.replaceChildren(); return; }
  const title = h("input", { type: "text", maxLength: 120, placeholder: "What does this change do?" });
  const send = h("button", { type: "button", className: "primary" }, "Propose change");
  send.onclick = async () => {
    if (!title.value.trim()) return toast("Say what the change does.", true);
    send.disabled = true;
    try {
      const r = await adminWrite<{ number: number; url: string }>("/api/admin/source/propose", { title: title.value.trim(), changes: [...src.staged.values()] });
      src.staged.clear(); src.open = null; src.files = [];
      toast(`Opened #${r.number}. FAM is testing it; merge it here once checks pass.`);
      sourceView();
    } catch (e: any) { toast(e.message, true); send.disabled = false; }
  };
  box.replaceChildren(h("h3", { className: "sub" }, `Your change (${src.staged.size} file${src.staged.size > 1 ? "s" : ""})`),
    ...[...src.staged.values()].map((s) => {
      const x = h("button", { type: "button", className: "quiet tiny" }, "Remove");
      x.onclick = () => { src.staged.delete(s.path); renderStaged(); renderFileList(); };
      return h("div", { className: "row" }, h("span", { className: "mono" }, s.path), h("span", { className: "small muted" }, s.delete ? "delete" : s.baseSha ? "edit" : "new"), x);
    }),
    h("label", {}, "Title"), title,
    h("p", { className: "small muted" }, "This opens a pull request on GitHub. Nothing goes live until you merge it."),
    h("div", { className: "row portal-actions" }, send));
}

// ---------- boot ----------
// Connecting ChatGPT or Claude to this account (OAuth): keep the request across sign-in.
{
  const c = new URLSearchParams(location.search).get("connect");
  if (c) { sessionStorage.setItem("fz_connect", c); history.replaceState(null, "", "/"); }
}
async function connectModal() {
  const c = sessionStorage.getItem("fz_connect");
  if (!c) return;
  sessionStorage.removeItem("fz_connect");
  let info: { app: string; host: string };
  try { info = await api("/api/oauth/request", { body: { connect: c } }); } catch (e: any) { return toast(e.message, true); }
  const allow = h("button", { className: "primary" }, `Allow ${info.app}`);
  const deny = h("button", {}, "Cancel");
  allow.onclick = async () => {
    allow.disabled = true;
    try { const r = await api<{ redirect: string }>("/api/oauth/approve", { body: { connect: c } }); location.href = r.redirect; }
    catch (e: any) { toast(e.message, true); allow.disabled = false; }
  };
  deny.onclick = () => ($("modal") as HTMLDialogElement).close();
  modal(h("h2", {}, `Connect ${info.app} to ${APP}?`),
    h("p", {}, `${info.app} (${info.host}) will be able to ask your AIs in ${APP} and read your recent answers, as you.`),
    h("p", { className: "small muted" }, `It uses your own API keys, and answers are saved in your ${APP} history. It never sees your keys or your sound key. To disconnect, remove ${APP} in that app's settings.`),
    h("div", { className: "row", style: "margin-top:14px" }, allow, deny));
}

async function boot(expectedInboxUser?: string) {
  await launchReady;
  // The inbox link is an explicit account switch, even with another session open.
  if (new URLSearchParams(location.search).get("next") === "frostbox") {
    sessionStorage.setItem("fz_next", "frostbox");
    history.replaceState(null, "", "/");
    return authView();
  }
  if (sessionStorage.getItem("fz_next") === "frostbox" && location.pathname !== "/") sessionStorage.removeItem("fz_next");
  // Cookie sends people here to sign in with their sound key, then takes them back.
  if (new URLSearchParams(location.search).get("next") === "cookie") { sessionStorage.setItem("fz_next", "cookie"); history.replaceState(null, "", "/"); }
  try {
    const session = await api<Me>("/api/me");
    if (expectedInboxUser && session.user.id !== expectedInboxUser) {
      throw new ApiError(409, "Virgo is still using another account. Allow cookies for this site and try again in the same tab.");
    }
    me = session;
  } catch (e: any) {
    if (expectedInboxUser) {
      if (e.status === 401) throw new ApiError(401, "Virgo accepted your key but the session didn’t persist. Allow cookies for this site and try again.");
      if (e instanceof ApiError) throw e;
      throw new ApiError(0, "Couldn’t confirm your Virgo session. Check your connection and try again.");
    }
    if (e.status === 401) return authView();
    $("view").replaceChildren(h("p", { className: "bad" }, e.message));
    return;
  }
  if (sessionStorage.getItem("fz_next") === "frostbox") {
    sessionStorage.removeItem("fz_next");
    if (me.member) { location.replace("/frostbox"); return; }
  }
  if (!me.member) return pendingView();
  if (sessionStorage.getItem("fz_next") === "cookie") { sessionStorage.removeItem("fz_next"); location.replace("/cookie"); return; }
  await loadWaiv();
  if (inviteFromHash()) {
    // A signed-in member opened a room invite.
    await api("/api/invites/redeem", { body: { token: inviteFromHash() } }).then(() => toast("Invite accepted.")).catch((e) => toast(e.message, true));
    history.replaceState(null, "", location.pathname + location.search);
  }
  appMode = pickMode();
  if (appMode === "portal") return portalView();
  if (appMode === "admin") { if (me.owner) return sourceView(); appMode = "chat"; history.replaceState(null, "", "/"); }
  room = newChatId();
  workspace();
  connectModal();
  if (location.hash === "#fi" && !$<HTMLDialogElement>("modal").open) {
    settingsModal();
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (location.hash === "#admin" && location.origin === ADMIN_ORIGIN && me.owner && !$<HTMLDialogElement>("modal").open) {
    history.replaceState(null, "", location.pathname + location.search);
    void adminModal();
  }
  if(location.hash==="#waiv-pick" && !$<HTMLDialogElement>("modal").open) {
    history.replaceState(null,"",location.pathname+location.search);
    checkWAIV();
  }
  // Opened from Android's share sheet: put the shared text and link in the message box
  // and attach any shared files. The service worker keeps them in a device-only inbox.
  const q = new URLSearchParams(location.search);
  let sharedText = [q.get("share_title"), q.get("share_text"), q.get("share_url")];
  let sharedFiles: File[] = [];
  if (q.get("shared") === "1") ({ text: sharedText, files: sharedFiles } = await openShareInbox());
  const shared = sharedText.filter((v, i, a) => v && a.indexOf(v) === i).join("\n");
  if (shared || sharedFiles.length || q.has("shared")) history.replaceState(null, "", "/");
  if (shared) {
    const box = $<HTMLTextAreaElement>("prompt");
    if (box) { box.value = shared.slice(0, 20000); box.focus(); box.dispatchEvent(new Event("input")); }
  }
  if (sharedFiles.length) await addFiles(sharedFiles);
  if (q.has("open")) history.replaceState(null, "", "/");
  await useLaunchedFiles();
  if (new URLSearchParams(location.search).get("upgrade")) { history.replaceState(null, "", "/"); if (!me.owner && me.plan.id === "free") planModal(); }
  const billing = new URLSearchParams(location.search).get("billing");
  if (billing === "success") {
    history.replaceState(null, "", "/");
    toast("Thanks! Waiting for Stripe to confirm the payment…");
    // The webhook usually lands within seconds; check for up to a minute.
    for (let i = 0; i < 20 && me.plan.id === "free"; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      try { me = await api<Me>("/api/me"); } catch { /* keep waiting */ }
    }
    if (me.plan.id !== "free") { workspace(); toast(`You're on ${me.plan.label} now.`); }
    else toast("Stripe has not confirmed your plan yet. Refresh before trying another payment.");
  }
}

// ---------- Android share sheet ----------
/** Reads and empties the share inbox that sw.js filled. Shares older than an hour are dropped. */
async function openShareInbox(): Promise<{ text: (string | null)[]; files: File[] }> {
  const none = { text: [] as (string | null)[], files: [] as File[] };
  if (!("caches" in self)) return none;
  try {
    const inbox = await caches.open("finux-share-inbox");
    const meta = await inbox.match("/share-inbox/meta");
    const out = none;
    if (meta) {
      const m = await meta.json() as { at: number; text: string[]; files: number };
      if (Date.now() - m.at < 3_600_000) {
        out.text = m.text;
        for (let i = 0; i < Math.min(m.files, 6); i++) {
          const r = await inbox.match(`/share-inbox/${i}`);
          if (r) out.files.push(new File([await r.blob()], decodeURIComponent(r.headers.get("x-name") ?? `shared-${i + 1}`), { type: r.headers.get("content-type") ?? "" }));
        }
      }
    }
    await caches.delete("finux-share-inbox");
    return out;
  } catch { return none; }
}

// ---------- installable app ----------
let installPrompt: any = null;
addEventListener("beforeinstallprompt", (e: Event) => {
  e.preventDefault();
  installPrompt = e;
  $("btn-install").hidden = false;
});
addEventListener("appinstalled", () => { installPrompt = null; $("btn-install").hidden = true; toast(`${APP} is installed. Open it from your home screen.`); });
$("btn-install").onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => null);
  installPrompt = null;
  $("btn-install").hidden = true;
};
if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));

const waivEntry=waivButton("FrostWAIV",openWAIV,"waiv-switch waiv-top");
waivEntry.title="Teach and chat locally without an AI key";
$("btn-new").before(waivEntry);
$("btn-menu").onclick = openDrawer;
$("btn-close").onclick = closeDrawer;
$("scrim").onclick = closeDrawer;
$("btn-new").onclick = () => openRoom(newChatId());
$("btn-new2").onclick = () => openRoom(newChatId());
$("model-pill").onclick = modelSheet;
for (const id of ["btn-settings", "btn-costs", "btn-card", "btn-easy", "btn-rooms", "btn-admin", "plan", "btn-upgrade", "btn-install"]) $(id).addEventListener("click", closeDrawer);
$("btn-settings").onclick = settingsModal;
$("btn-costs").onclick = () => costsModal();
$("btn-card").onclick = () => cardModal();
$("btn-easy").onclick = () => { setEasy(!easy); workspace(); };
setEasy(easy);
$("btn-upgrade").onclick = planModal;
$("plan").onclick = planModal;
$("btn-rooms").onclick = roomsModal;
$("btn-admin").onclick = adminModal;
$("btn-out").onclick = signOut;
boot();

// ---------- AI cost page ----------
interface UsageLine { provider: ProviderId; model: string; calls: number; failed: number; inputTokens: number; outputTokens: number; untracked: number; includedCents: number; ownKeyCents: number | null }
const tokens = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
/** What each AI was used for and cost this month (or last month), per model. */
async function costsModal(monthOffset = 0) {
  const d = new Date();
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - monthOffset, 1));
  const month = `${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, "0")}`;
  const name = m.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
  const tabs = h("div", { className: "seg", role: "tablist" }, ...([[0, "This month"], [1, "Last month"]] as const).map(([o, label]) => {
    const b = h("button", { type: "button", role: "tab", "aria-selected": String(o === monthOffset) }, label);
    b.onclick = () => costsModal(o);
    return b;
  }));
  const body = h("div", { className: "costs" }, h("p", { className: "muted" }, "Loading…"));
  modal(h("h2", {}, "AI costs"), tabs, body);
  let lines: UsageLine[];
  try { lines = (await api<{ lines: UsageLine[] }>(`/api/usage?month=${month}`)).lines; }
  catch (e: any) { body.replaceChildren(h("p", { className: "muted" }, e?.message ?? "Couldn't load your costs.")); return; }
  if (!lines.length) { body.replaceChildren(h("p", { className: "muted" }, `No AI answers in ${name}.`)); return; }
  const byAI = PROVIDERS.map((p) => ({ p, rows: lines.filter((l) => l.provider === p.id) })).filter((x) => x.rows.length);
  let total = 0, unknown = false, untracked = 0;
  const blocks = byAI.map(({ p, rows }) => {
    const calls = rows.reduce((n, r) => n + r.calls, 0);
    const failed = rows.reduce((n, r) => n + r.failed, 0);
    const inTok = rows.reduce((n, r) => n + r.inputTokens, 0), outTok = rows.reduce((n, r) => n + r.outputTokens, 0);
    const included = rows.reduce((n, r) => n + r.includedCents, 0);
    const ownKnown = rows.every((r) => r.ownKeyCents !== null);
    const own = rows.reduce((n, r) => n + (r.ownKeyCents ?? 0), 0);
    untracked += rows.reduce((n, r) => n + r.untracked, 0);
    total += included + own; if (!ownKnown) unknown = true;
    const cost = ownKnown ? money(included + own) : included ? `${money(included)} + your own key` : "Billed to your own key";
    const g = KEY_GUIDE[p.id];
    return h("div", { className: "cost-row", style: `--c:${p.color}` },
      h("div", { className: "cost-head" }, h("strong", {}, p.label), h("span", { className: "cost-amt" }, cost)),
      h("p", { className: "small muted" }, `${calls} answer${calls === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ""} · ${tokens(inTok)} tokens in, ${tokens(outTok)} out`),
      ...rows.map((r) => h("p", { className: "small muted cost-model" }, `${r.model}: ${r.calls} answer${r.calls === 1 ? "" : "s"}`)),
      ...(ownKnown ? [] : [h("p", { className: "small muted" }, "Your exact bill for this AI is at ", h("a", { href: `https://${g.site}`, target: "_blank", rel: "noopener" }, g.site + " ↗"), ".")]));
  });
  body.replaceChildren(
    h("div", { className: "cost-total" }, h("span", {}, name), h("strong", {}, unknown ? (total ? `${money(total)} + own keys` : "On your own keys") : money(total))),
    ...blocks,
    ...(untracked ? [h("p", { className: "small muted" }, `${untracked} earlier answer${untracked === 1 ? "" : "s"} came before token counting started, so they show no tokens.`)] : []),
    h("p", { className: "small muted" }, "Calls on your own keys are billed by each AI company. Failed answers cost nothing here."));
}

/** The member's PRESS card from wav.finux.tech, with their name, join date and a QR check. */
async function cardModal() {
  let c: Card;
  try { c = await api<Card>("/api/card"); } catch (e: any) { return toast(e.message, true); }
  const svg = cardSvg(c);
  const pic = h("img", { className: "member-card", alt: `Membership card for ${c.name}`, src: URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })) });
  const save = h("button", { className: "primary" }, "Save card");
  save.onclick = async () => {
    try {
      const png = await cardPng(svg);
      const file = new File([png], "membership-card.png", { type: "image/png" });
      if ((navigator as any).canShare?.({ files: [file] })) await navigator.share({ files: [file], title: "Membership card" });
      else Object.assign(h("a", { href: URL.createObjectURL(png), download: "membership-card.png" }), {}).click();
    } catch (e: any) { if (e?.name !== "AbortError") toast(e.message, true); }
  };
  modal(h("h2", {}, "Membership card"), pic, h("div", { className: "row" }, save), h("p", { className: "small muted" }, "Anyone who scans the code sees whether your card is valid."));
}

/** Virgo's FrostQore node view: the newest blocks from the Frost.it explorer, which replays and checks every block. */
async function chainModal() {
  type Chain = { ok: true; network: string; height: number; issued: string; tip: string; verified: boolean; blocks: { height: number; id: string; time: number; miner: string; payout: string }[] } | { ok: false; message: string };
  let c: Chain;
  try { c = await api<Chain>("/api/chain"); } catch (e: any) { return toast(e.message, true); }
  if (!c.ok) return modal(h("h2", {}, "FrostQore node"), h("p", {}, c.message));
  const short = (x: string) => (x ? `${x.slice(0, 8)}…${x.slice(-4)}` : "");
  const when = (t: number) => (t ? new Date(t * 1000).toLocaleString() : "");
  modal(
    h("h2", {}, "FrostQore node"),
    h("p", { className: "small muted" }, `${c.network} · ${c.height} blocks · ${c.issued} QOIN issued · ${c.verified ? "every block checked" : "not checked"}`),
    h("table", { className: "chain" },
      h("tr", {}, h("th", {}, "Block"), h("th", {}, "Time"), h("th", {}, "Miner"), h("th", {}, "Reward")),
      ...c.blocks.map((b) => h("tr", {}, h("td", { className: "mono" }, `#${b.height}`), h("td", { className: "small" }, when(b.time)), h("td", { className: "mono small", title: b.miner }, short(b.miner)), h("td", {}, b.payout)))),
    h("p", { className: "small muted" }, "From the Frost.it chain explorer. A new block comes about every 5 minutes."),
  );
}
