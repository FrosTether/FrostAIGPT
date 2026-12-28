// Cookie: the personal assistant page. Same sign-in, keys and AIs as LibreTY.
import { stripActions, reminderIcs, type CookieItem, type CookieKind } from "../../lib/cookie.ts";
import { Wave } from "./cookie-wave.ts";
import type { Snapshot, Ticket } from "../../lib/finp-restaurant.ts";

type Me = { user: { id: string; name: string }; member: boolean; owner: boolean };
type Post = { id: number; author: string; body: string; kind: string; request_id: string | null; sent: number };
type Tab = "today" | "chat" | "lists" | "restaurant";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: (Node | string | null | false | undefined)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "dataset") Object.assign(el.dataset, v);
    else if (k.startsWith("aria-") || k === "role" || k === "for") el.setAttribute(k, String(v));
    else (el as any)[k] = v;
  }
  for (const c of kids) if (c !== null && c !== false && c !== undefined) el.append(c);
  return el;
}
let toastTimer = 0;
function toast(msg: string, bad = false) {
  const t = $("toast");
  t.textContent = msg; t.className = bad ? "toast bad" : "toast"; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { t.hidden = true; }, 4500);
}
class ApiError extends Error { status = 0; code?: string }
async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(path, {
    method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
    headers: { "x-finux": "build", ...(me ? { "x-frozen-account": me.user.id } : {}), ...(opts.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, credentials: "same-origin",
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new ApiError(j.error ?? "Something went wrong. Try again."); e.status = r.status; e.code = j.code; throw e; }
  return j as T;
}

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const params = new URLSearchParams(location.search);
let me: Me | null = null;
let items: CookieItem[] = [];
let tab: Tab = (["today", "chat", "lists", "restaurant"] as const).find((t) => t === params.get("view")) ?? "today";
let speak = localStorage.getItem("cookie_speak") === "1";
let busy = false;

const when = (ms: number) => {
  const d = new Date(ms), now = new Date();
  const day = d.toDateString() === now.toDateString() ? "Today"
    : d.toDateString() === new Date(now.getTime() + 86_400_000).toDateString() ? "Tomorrow"
    : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return `${day}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
};
const greeting = () => { const hr = new Date().getHours(); return hr < 5 ? "Up late" : hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening"; };
const firstName = () => (me?.user.name ?? "").split(/[\s.@]/)[0] || "there";

// ---------- read aloud ----------
/** Reads text aloud when Read aloud is on. Resolves when it's done (right away when it's off). */
function say(text: string, wave?: Wave): Promise<void> {
  if (!speak || !("speechSynthesis" in window)) return Promise.resolve();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[*_`#>]/g, "").slice(0, 2000));
  return new Promise((done) => {
    u.onstart = () => wave?.setMode("speak");
    u.onboundary = () => wave?.pulse(0.45 + Math.random() * 0.4);
    u.onend = u.onerror = () => { wave?.setMode("idle"); done(); };
    speechSynthesis.speak(u);
  });
}
function speakButton() {
  const b = $<HTMLButtonElement>("btn-speak");
  b.hidden = !("speechSynthesis" in window);
  const paint = () => { b.textContent = `Read aloud: ${speak ? "on" : "off"}`; b.setAttribute("aria-pressed", String(speak)); };
  paint();
  b.onclick = () => { speak = !speak; localStorage.setItem("cookie_speak", speak ? "1" : "0"); if (!speak) speechSynthesis.cancel(); paint(); };
}

// ---------- talking (speech to text) ----------
const Recognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
/** Hears one thing you say. onText gets the words so far; onDone gets the final words ("" if nothing). */
function listen(onText: (t: string) => void, onDone: (t: string) => void, wave?: Wave): (() => void) | null {
  if (!Recognition) { toast("This browser can't hear you yet. Use Chrome on Android, or type instead.", true); return null; }
  const rec = new Recognition();
  rec.lang = navigator.language || "en-US"; rec.interimResults = true; rec.continuous = false;
  let final = "", ended = false;
  wave?.setMode("listen");
  rec.onsoundstart = rec.onspeechstart = () => wave?.pulse(0.5);
  rec.onresult = (e: any) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) final += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
    }
    wave?.pulse(0.55 + Math.random() * 0.45);
    onText((final + interim).trim());
  };
  rec.onerror = (e: any) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") toast("Cookie needs the microphone. Allow it in the browser's site settings.", true); };
  rec.onend = () => { if (ended) return; ended = true; wave?.setMode("idle"); onDone(final.trim()); };
  try { rec.start(); } catch { ended = true; wave?.setMode("idle"); onDone(""); return null; }
  return () => { try { rec.stop(); } catch { /* already stopped */ } };
}

// ---------- the voice sheet: Cookie as your phone's assistant ----------
let sheetOpen = false;
function voiceSheet(after?: () => void) {
  if (sheetOpen) return;
  sheetOpen = true;
  const canvas = h("canvas", { className: "wave big", "aria-hidden": "true" });
  const caption = h("p", { className: "caption" }, Recognition ? "Listening…" : "Type what you need.");
  const reply = h("p", { className: "answer" });
  const box = h("input", { type: "text", placeholder: "Or type to Cookie", maxLength: 20000, "aria-label": "Message to Cookie" });
  const again = h("button", { type: "button", className: "alt" }, "Talk again");
  const done = h("button", { type: "button", className: "ghost" }, "Done");
  const form = h("form", { className: "sheet-type" }, box);
  const panel = h("div", { className: "sheet", role: "dialog", "aria-modal": "true", "aria-label": "Talk to Cookie" },
    canvas, caption, reply, form, h("div", { className: "row" }, again, done));
  const shade = h("div", { className: "shade" }, panel);
  document.body.append(shade);
  const wave = new Wave(canvas);
  let stop: (() => void) | null = null;
  let changed = false;
  const close = () => {
    stop?.(); if ("speechSynthesis" in window) speechSynthesis.cancel();
    wave.stop(); shade.remove(); sheetOpen = false; document.removeEventListener("keydown", esc);
    if (changed) after?.();
  };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", esc);
  shade.onclick = (e) => { if (e.target === shade) close(); };
  done.onclick = close;
  const ask = async (text: string) => {
    if (!text) { caption.textContent = "I didn't catch that. Tap Talk again, or type."; return; }
    caption.textContent = `“${text}”`;
    reply.textContent = ""; again.disabled = true; box.disabled = true;
    wave.setMode("think");
    try {
      const r = await askCookie(text);
      changed = true;
      wave.setMode("idle");
      reply.replaceChildren(r.text, savedLine(r.saved, r.finished) ?? "");
      await say(r.text, wave);
    } catch (e: any) {
      wave.setMode("idle");
      reply.replaceChildren(h("span", { className: "bad" }, e.message));
    } finally { again.disabled = false; box.disabled = false; }
  };
  const hear = () => {
    reply.textContent = ""; caption.textContent = "Listening…";
    stop = listen((t) => { caption.textContent = t || "Listening…"; }, (t) => { stop = null; ask(t); }, wave);
    if (!stop) { caption.textContent = "Type what you need."; box.focus(); }
  };
  again.onclick = () => { if ("speechSynthesis" in window) speechSynthesis.cancel(); hear(); };
  form.onsubmit = (e) => { e.preventDefault(); const t = box.value.trim(); box.value = ""; stop?.(); stop = null; ask(t); };
  if (Recognition) hear(); else box.focus();
}

// ---------- reminders that ring while Cookie is open ----------
const rung = new Set<number>(JSON.parse(localStorage.getItem("cookie_rung") ?? "[]"));
function checkDue() {
  const now = Date.now();
  for (const i of items) {
    if (i.kind !== "reminder" || i.done || !i.due || i.due > now || rung.has(i.id)) continue;
    if (now - i.due > 6 * 3_600_000) { rung.add(i.id); continue; } // too old to ring
    rung.add(i.id);
    if ("Notification" in window && Notification.permission === "granted") {
      navigator.serviceWorker?.getRegistration().then((reg) => { if (reg) return reg.showNotification("Cookie", { body: i.body, icon: "/cookie-192.png", tag: `cookie-${i.id}` }); new Notification("Cookie", { body: i.body }); })
        .catch(() => toast(`Reminder: ${i.body}`));
    } else toast(`Reminder: ${i.body}`);
    navigator.vibrate?.([200, 100, 200]);
    void say(`Reminder: ${i.body}`);
  }
  localStorage.setItem("cookie_rung", JSON.stringify([...rung].slice(-300)));
}
function downloadIcs(i: CookieItem) {
  const blob = new Blob([reminderIcs({ id: i.id, body: i.body, due: i.due! }, location.host)], { type: "text/calendar" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `cookie-reminder-${i.id}.ics` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- data ----------
async function loadItems() { items = (await api<{ items: CookieItem[] }>("/api/cookie/items")).items; }
async function addItem(kind: CookieKind, body: string, due: number | null) {
  const { item } = await api<{ item: CookieItem }>("/api/cookie/items", { body: { kind, body, due } });
  items.push(item);
  return item;
}
async function setDone(i: CookieItem, done: boolean) {
  const { item } = await api<{ item: CookieItem }>(`/api/cookie/items/${i.id}`, { method: "PATCH", body: { done } });
  Object.assign(i, item);
}
async function remove(i: CookieItem) {
  await api(`/api/cookie/items/${i.id}`, { method: "DELETE" });
  items = items.filter((x) => x.id !== i.id);
}

// ---------- asking Cookie ----------
async function askCookie(prompt: string): Promise<{ text: string; ai: string; saved: CookieItem[]; finished: number[] }> {
  const requestId = crypto.randomUUID();
  const send = (retry: boolean) => api<any>("/api/cookie/ask", { body: { prompt, requestId, zone, retry } });
  let r: any;
  try { r = await send(false); } catch (e: any) { if (e.status && e.status < 500) throw e; r = await send(true); }
  const ok = (r.results ?? []).find((x: any) => x.ok);
  if (!ok) throw new Error((r.results ?? [])[0]?.message ?? "Cookie couldn't get an answer. Try again.");
  for (const s of r.saved ?? []) items.push(s);
  for (const id of r.finished ?? []) { const it = items.find((x) => x.id === id); if (it) it.done = 1; }
  return { text: stripActions(String(ok.text ?? "")), ai: aiName(ok.provider), saved: r.saved ?? [], finished: r.finished ?? [] };
}
const aiName = (p: string) => ({ gemini: "Gemini", anthropic: "Claude", openai: "GPT", xai: "Grok", meta: "Muse" } as Record<string, string>)[p] ?? p;
function savedLine(saved: CookieItem[], finished: number[]) {
  const parts = saved.map((s) => s.kind === "reminder" ? `Reminder set for ${when(s.due!)}` : s.kind === "todo" ? "Added to your to-dos" : "Saved to your notes");
  if (finished.length) parts.push(`Marked ${finished.length === 1 ? "one item" : `${finished.length} items`} done`);
  return parts.length ? h("p", { className: "saved" }, parts.join(". ") + ".") : null;
}

// ---------- views ----------
function render() {
  if (tab !== "restaurant") stopRestaurantMic();
  for (const b of document.querySelectorAll<HTMLButtonElement>("#tabs button")) b.setAttribute("aria-current", String(b.dataset.tab === tab));
  if (tab === "today") { todayView(); hero?.wave.start(); } else { hero?.wave.stop(); if (tab === "chat") chatView(); else if (tab === "restaurant" && me?.owner) void restaurantView(); else listsView(); }
}

function itemRow(i: CookieItem, after: () => void) {
  const box = h("input", { type: "checkbox", checked: !!i.done, "aria-label": `Done: ${i.body}` });
  box.onchange = async () => { try { await setDone(i, box.checked); after(); } catch (e: any) { toast(e.message, true); box.checked = !box.checked; } };
  const del = h("button", { className: "ghost small", type: "button", "aria-label": `Delete ${i.body}` }, "Delete");
  del.onclick = async () => { try { await remove(i); after(); } catch (e: any) { toast(e.message, true); } };
  const cal = i.kind === "reminder" && i.due && !i.done ? h("button", { className: "ghost small", type: "button", title: "Your phone's calendar will alert you even when Cookie is closed." }, "Add to calendar") : null;
  if (cal) cal.onclick = () => downloadIcs(i);
  const overdue = i.kind === "reminder" && !i.done && i.due && i.due < Date.now();
  return h("li", { className: i.done ? "item done" : "item" },
    box,
    h("div", { className: "body" }, h("span", {}, i.body), i.due ? h("span", { className: overdue ? "when late" : "when" }, when(i.due)) : null),
    h("div", { className: "acts" }, cal, del));
}

function quickAdd(after: () => void) {
  const kind = h("select", { "aria-label": "What to save" },
    h("option", { value: "reminder" }, "Reminder"), h("option", { value: "todo" }, "To-do"), h("option", { value: "note" }, "Note"));
  const text = h("input", { type: "text", placeholder: "What should Cookie keep?", maxLength: 1000, "aria-label": "What to save" });
  const time = h("input", { type: "datetime-local", "aria-label": "When" });
  const go = h("button", { type: "submit" }, "Save");
  const paintTime = () => { time.hidden = kind.value === "note"; time.required = kind.value === "reminder"; };
  kind.onchange = paintTime; paintTime();
  const form = h("form", { className: "quick" }, kind, text, time, go);
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = text.value.trim();
    if (!body) return text.focus();
    const due = kind.value === "note" || !time.value ? null : new Date(time.value).getTime();
    go.disabled = true;
    try { await addItem(kind.value as CookieKind, body, due); text.value = ""; time.value = ""; toast("Saved."); after(); }
    catch (e: any) { toast(e.message, true); }
    finally { go.disabled = false; }
  };
  return form;
}

function todayView() {
  const now = Date.now();
  const endOfDay = new Date(); endOfDay.setHours(23, 59, 59, 999);
  const open = items.filter((i) => !i.done);
  const due = open.filter((i) => i.kind === "reminder" && i.due && i.due <= endOfDay.getTime()).sort((a, b) => a.due! - b.due!);
  const later = open.filter((i) => i.kind === "reminder" && i.due && i.due > endOfDay.getTime()).sort((a, b) => a.due! - b.due!).slice(0, 3);
  const todos = open.filter((i) => i.kind === "todo").slice(0, 8);
  const summary = h("div", { className: "card summary", hidden: true });
  const myDay = h("button", { type: "button", className: "big" }, "My day");
  myDay.onclick = async () => {
    myDay.disabled = true; myDay.textContent = "Thinking…"; hero?.wave.setMode("think");
    summary.hidden = false; summary.replaceChildren(h("p", { className: "muted" }, "Cookie is looking over your day…"));
    try {
      const r = await askCookie("Give me my day: what's due or overdue, what's coming up, and what to focus on. Keep it short.");
      summary.replaceChildren(h("p", { className: "answer" }, r.text), h("p", { className: "by" }, `from ${r.ai}`));
      void say(r.text, hero?.wave);
    } catch (e: any) { summary.replaceChildren(h("p", { className: "bad" }, e.message)); }
    finally { myDay.disabled = false; myDay.textContent = "My day"; if (hero?.wave.mode === "think") hero.wave.setMode("idle"); }
  };
  const talk = h("button", { type: "button", className: "big alt" }, "Talk to Cookie");
  talk.onclick = () => voiceSheet(() => render());
  const rerender = () => todayView();
  $("view").replaceChildren(
    h("section", { className: "hello" },
      heroWave(),
      h("h1", {}, `${greeting()}, ${firstName()}`),
      h("p", { className: "muted" }, new Date(now).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }))),
    h("div", { className: "row" }, myDay, talk),
    summary,
    h("section", { className: "card" }, h("h2", {}, "Due today"),
      due.length ? h("ul", { className: "items" }, ...due.map((i) => itemRow(i, rerender))) : h("p", { className: "muted" }, "Nothing due today.")),
    later.length ? h("section", { className: "card" }, h("h2", {}, "Coming up"), h("ul", { className: "items" }, ...later.map((i) => itemRow(i, rerender)))) : "",
    todos.length ? h("section", { className: "card" }, h("h2", {}, "To-dos"), h("ul", { className: "items" }, ...todos.map((i) => itemRow(i, rerender)))) : "",
    h("section", { className: "card" }, h("h2", {}, "Quick save"), quickAdd(rerender)),
    notifyOffer() ?? "",
  );
  if (params.get("myday")) { params.delete("myday"); history.replaceState(null, "", location.pathname + "?view=today"); myDay.click(); }
}

let hero: { canvas: HTMLCanvasElement; wave: Wave } | null = null;
function heroWave() {
  if (!hero) { const canvas = h("canvas", { className: "wave small", "aria-hidden": "true" }); hero = { canvas, wave: new Wave(canvas) }; }
  return hero.canvas;
}

function notifyOffer() {
  if (!("Notification" in window) || Notification.permission !== "default") return null;
  const b = h("button", { type: "button", className: "ghost" }, "Turn on reminder alerts");
  b.onclick = async () => { const p = await Notification.requestPermission(); toast(p === "granted" ? "Reminder alerts are on while Cookie is open." : "Alerts stay off. Cookie will show reminders on screen."); b.remove(); };
  return h("p", { className: "small muted center" }, b);
}

async function chatView() {
  const feed = h("div", { className: "feed", role: "log", "aria-label": "Conversation with Cookie" });
  const box = h("textarea", { rows: 1, placeholder: "Ask Cookie, or say “remind me to…”", maxLength: 20000, "aria-label": "Message to Cookie" });
  const mic = h("button", { type: "button", className: "mic" }, "Talk");
  const send = h("button", { type: "submit" }, "Send");
  const form = h("form", { className: "composer" }, box, mic, send);
  $("view").replaceChildren(feed, form);
  box.oninput = () => { box.style.height = "auto"; box.style.height = Math.min(box.scrollHeight, 160) + "px"; };
  box.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !matchMedia("(pointer: coarse)").matches) { e.preventDefault(); form.requestSubmit(); } };
  const bubble = (who: "me" | "cookie", text: string, by?: string, extra?: Node | null) =>
    h("div", { className: `msg ${who}` }, h("p", {}, text), by ? h("span", { className: "by" }, by) : null, extra ?? null);
  const scroll = () => feed.lastElementChild?.scrollIntoView({ block: "end" });
  try {
    const { posts } = await api<{ posts: Post[] }>("/api/posts?room=cookie");
    const shown = posts.slice().sort((a, b) => a.id - b.id).slice(-40);
    if (!shown.length) feed.append(bubble("cookie", `Hi ${firstName()}, I'm Cookie. Ask me anything, or tell me what to remember. Try “remind me to call the bank tomorrow at 10”.`));
    for (const p of shown) feed.append(p.kind === "question" ? bubble("me", p.body) : bubble("cookie", stripActions(p.body), p.author));
    scroll();
  } catch (e: any) { feed.append(h("p", { className: "bad" }, e.message)); }
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = box.value.trim();
    if (!text || busy) return;
    busy = true; send.disabled = true; box.value = ""; box.dispatchEvent(new Event("input"));
    feed.append(bubble("me", text));
    const wait = h("div", { className: "msg cookie thinking" }, h("p", {}, "…"));
    feed.append(wait); scroll();
    try {
      const r = await askCookie(text);
      wait.replaceWith(bubble("cookie", r.text, r.ai, savedLine(r.saved, r.finished)));
      void say(r.text);
    } catch (e: any) {
      wait.replaceWith(h("div", { className: "msg cookie" }, h("p", { className: "bad" }, e.message)));
      if (e.code === "no_keys") feed.append(h("p", { className: "center" }, h("a", { href: "/" }, "Open LibreTY to connect an AI")));
    } finally { busy = false; send.disabled = false; scroll(); }
  };
  mic.onclick = () => voiceSheet(() => { if (tab === "chat") chatView(); });
}

function listsView() {
  const rerender = () => listsView();
  const group = (title: string, kind: CookieKind) => {
    const mine = items.filter((i) => i.kind === kind).sort((a, b) => a.done - b.done || (a.due ?? Infinity) - (b.due ?? Infinity) || b.id - a.id);
    return h("section", { className: "card" }, h("h2", {}, title),
      mine.length ? h("ul", { className: "items" }, ...mine.map((i) => itemRow(i, rerender))) : h("p", { className: "muted" }, "Nothing here yet."));
  };
  $("view").replaceChildren(
    h("section", { className: "card" }, h("h2", {}, "Save something"), quickAdd(rerender)),
    group("Reminders", "reminder"), group("To-dos", "todo"), group("Notes", "note"),
    h("p", { className: "small muted center" }, "Reminders ring while Cookie is open. Tap Add to calendar on one and your phone's calendar alerts you even when Cookie is closed."),
  );
}


// ---------- FINP restaurant operator panel (locally reviewed, no dispatch) ----------
type Tracking = {ticket_id:string; provider:string; delivery_id:string; event_name:string|null; happened:number|null};
type FinpStatus = {menu: Snapshot|null; tickets: Ticket[]; tracking: Tracking[]; webhooks:boolean; webhookProviders:("doordash"|"uber")[]; dispatchEnabled:false};
const money = (c:number) => "$"+(c/100).toFixed(2);
let stopOrderCapture: (()=>void)|null = null;
let captureGeneration=0;
function stopRestaurantMic(){
  captureGeneration++;
  const stop=stopOrderCapture;
  stopOrderCapture=null;
  stop?.();
}
async function restaurantView(){
  stopRestaurantMic();
  const panel=h("section",{className:"card finp-panel"},h("h1",{},"FINP restaurant"),h("p",{className:"muted"},"Voice order review • POS and courier dispatch disconnected."),
    h("p",{className:"small"},"Import the restaurant’s own snapshot. Cookie records a reviewed local order envelope; it does not send orders, charge customers or request drivers."));
  const content=h("section",{className:"card finp-panel"},h("p",{},"Loading restaurant tools…"));
  $("view").replaceChildren(panel,content);
  let status:FinpStatus;
  try{status=await api<FinpStatus>("/api/cookie/finp");}catch(e:any){content.replaceChildren(h("p",{className:"bad"},e.message));return;}
  if(tab!=="restaurant"||!content.isConnected)return;
  const menu=status.menu;
  const importBox=h("textarea",{rows:6,maxLength:65000,"aria-label":"Restaurant menu JSON",placeholder:JSON.stringify({
    locationId:"YOUR_STORE_ID",locationName:"Your restaurant",items:[{id:"POS_ITEM_ID",name:"Example item",aliases:["example items"],priceCents:500,active:true,requiresModifiers:false}]
  },null,2)});
  if(menu)importBox.value=JSON.stringify({locationId:menu.locationId,locationName:menu.locationName,items:menu.items},null,2);
  const importButton=h("button",{type:"button"},"Import menu snapshot");
  const importInfo=h("p",{className:"small muted"},"USD cents only. Required modifiers and unavailable items are blocked. Snapshot expires in 24 hours.");
  const errLine=h("p",{className:"bad",role:"status"});
  importButton.onclick=async()=>{
    importButton.disabled=true;errLine.textContent="";
    try{
      const parsed=JSON.parse(importBox.value);
      await api("/api/cookie/finp/menu",{body:{menu:parsed,expectedRevision:menu?.revision??null}});
      if(content.isConnected&&tab==="restaurant")void restaurantView();
    }catch(e:any){errLine.textContent=e.message;}
    finally{importButton.disabled=false;}
  };
  const importArea=h("details",{open:!menu},h("summary",{},"Restaurant menu settings"),importInfo,importBox,importButton,errLine);
  const review=h("section",{className:"finp-review"});
  const transcript=h("textarea",{rows:3,maxLength:500,"aria-label":"Order transcript",placeholder:"Two classic burgers and one iced tea"});
  const build=h("button",{type:"button",disabled:!menu},"Review order");
  const mic=h("button",{type:"button",className:"alt",disabled:!menu||!Recognition},"Dictate order");
  const note=h("p",{className:"small muted"},"Speech recognition uses your browser’s speech service and may use its network. Cookie does not save the recording or transcript. Type instead if preferred.");
  const feedback=h("p",{role:"status"});
  const confirmState=(ticket:Ticket,envelope:unknown)=>{
    review.replaceChildren(h("h2",{},"Reviewed locally — not submitted"),
      h("p",{},ticket.lines.map(x=>String(x.quantity)+" × "+x.name).join(" · ")),
      h("p",{},"Snapshot subtotal: "+money(ticket.subtotalCents)),
      h("p",{className:"muted small"},"No POS order, payment, delivery quote or courier dispatch occurred."));
    const dl=h("button",{type:"button",className:"alt"},"Download reviewed order");
    dl.onclick=()=>{
      const url=URL.createObjectURL(new Blob([JSON.stringify(envelope,null,2)],{type:"application/json"}));
      const link=h("a",{href:url,download:"finp-order-"+ticket.id+".json"});
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    review.append(dl);
    if(status.webhooks){
      const p=h("select",{"aria-label":"Sandbox delivery provider"},...status.webhookProviders.map(v=>h("option",{value:v},v==="doordash"?"DoorDash Drive":"Uber Direct")));
      const id=h("input",{type:"text",maxLength:100,"aria-label":"Existing sandbox delivery ID",placeholder:"Existing sandbox delivery ID"});
      const link=h("button",{type:"button"},"Track existing sandbox delivery");
      link.onclick=async()=>{
        link.disabled=true;
        try{await api("/api/cookie/finp/link",{body:{id:ticket.id,provider:p.value,deliveryId:id.value.trim()}});toast("Linked for tracking only.");}
        catch(e:any){toast(e.message,true);}finally{link.disabled=false;}
      };
      review.append(h("p",{className:"small muted"},"For an already-created sandbox delivery only. This never requests a driver."),p,id,link);
    }
  };
  const showTicket=(ticket:Ticket)=>{
    const list=h("ul",{className:"items"},...ticket.lines.map(line=>h("li",{className:"item"},h("div",{className:"body"},line.quantity+" × "+line.name,h("span",{className:"when"},"POS item ID "+line.id+" · "+money(line.priceCents)+" each")),h("span",{},money(line.priceCents*line.quantity)))));
    const confirm=h("button",{type:"button"},"Confirm reviewed order locally");
    confirm.onclick=async()=>{
      confirm.disabled=true;
      try{
        const r=await api<{ticket:Ticket;envelope:unknown}>("/api/cookie/finp/confirm",{body:{id:ticket.id,revision:ticket.revision,subtotalCents:ticket.subtotalCents,confirm:"reviewed-local-only"}});
        if(review.isConnected&&confirm.isConnected&&tab==="restaurant")confirmState(r.ticket,r.envelope);
      }catch(e:any){feedback.textContent=e.message;confirm.disabled=false;}
    };
    if(ticket.confirmed!==null){confirmState(ticket,{schema:"finp.reviewed-order.v1",state:"reviewed_not_submitted",...ticket});return;}
    review.replaceChildren(h("h2",{},"Review your exact items"),list,h("p",{},"Snapshot subtotal: "+money(ticket.subtotalCents)),
      h("p",{className:"small muted"},"Before tax, fees, tip and discounts. Not a price calculated by the POS. Changes require a new draft. Expires after 10 minutes."),confirm);
  };
  const invalidate=()=>review.replaceChildren();
  transcript.oninput=()=>{stopRestaurantMic();invalidate();feedback.textContent="";};
  mic.onclick=()=>{
    stopRestaurantMic();
    const generation=++captureGeneration;
    invalidate();feedback.textContent="Listening…";
    stopOrderCapture=listen(t=>{if(generation===captureGeneration&&transcript.isConnected)transcript.value=t;},t=>{
      if(generation!==captureGeneration||!transcript.isConnected||tab!=="restaurant")return;
      stopOrderCapture=null;
      if(t)transcript.value=t;
      feedback.textContent=t?"Check the transcript, then tap Review order.":"No speech captured. You can type.";
      mic.disabled=!menu||!Recognition;
      build.disabled=!menu;
    });
    if(stopOrderCapture){build.disabled=true;mic.textContent="Restart dictation";}
    else feedback.textContent="Speech unavailable. Type your order.";
  };
  build.onclick=async()=>{
    stopRestaurantMic();
    if(!menu||!transcript.value.trim())return;
    invalidate();feedback.textContent="";
    const input=transcript.value;
    build.disabled=true;
    try{
      const r=await api<{ticket:Ticket}>("/api/cookie/finp/draft",{body:{transcript:input,revision:menu.revision}});
      if(transcript.isConnected&&transcript.value===input&&tab==="restaurant")showTicket(r.ticket);
    }catch(e:any){feedback.textContent=e.message;}
    finally{build.disabled=!menu;}
  };
  // Editing while the browser is listening must always re-enable typed review.
  transcript.addEventListener("input",()=>{build.disabled=!menu;mic.textContent="Dictate order";});
  const history=h("section",{className:"finp-panel"},h("h2",{},"Recent local tickets"),
    h("p",{className:"small muted"},"Saved envelopes stay tied to their original menu revision."));
  for(const t of status.tickets){
    const b=h("button",{type:"button",className:"ghost"},(t.confirmed!==null?"Reviewed":"Draft")+" · "+money(t.subtotalCents)+" · "+when(t.created));
    b.onclick=()=>{stopRestaurantMic();feedback.textContent="";showTicket(t);review.scrollIntoView({block:"nearest"});};history.append(b);
  }
  if(!status.tickets.length)history.append(h("p",{className:"muted"},"No recent local tickets."));
  const refresh=h("button",{type:"button",className:"ghost"},"Refresh observations");refresh.onclick=()=>void restaurantView();
  const tracking=h("section",{className:"finp-panel"},h("h2",{},"Sandbox courier observations"),h("p",{className:"small muted"},"Bounded status observations, not authoritative current delivery state."),refresh);
  for(const e of status.tracking)tracking.append(h("p",{className:"small"},e.provider+" · "+e.delivery_id+" · "+(e.event_name??"Awaiting event")+(e.happened?" · "+when(e.happened):"")));
  if(!status.tracking.length)tracking.append(h("p",{className:"muted"},"No linked sandbox courier events."));
  content.replaceChildren(h("h2",{},"Order from a menu"),importArea,
    menu?h("p",{},menu.locationName+" · imported "+when(menu.importedAt)):h("p",{className:"muted"},"No restaurant menu imported."),
    ...(menu?menu.items.map(i=>h("p",{className:"small"},i.name+" · "+money(i.priceCents)+(i.active&&!i.requiresModifiers?"":" · not available for voice order"))):[]),
    transcript,h("div",{className:"row"},mic,build),note,feedback,review,history,tracking);
}

function signInView(pending = false) {
  $("tabs").hidden = true;
  $("view").replaceChildren(h("section", { className: "hello center" },
    h("img", { src: "/cookie-512.png", alt: "", className: "hero", width: 120, height: 120 }),
    h("h1", {}, "Cookie"),
    h("p", {}, pending ? "Your account is waiting for the owner's approval. Cookie opens once you're in." : "Your personal assistant. Sign in with your LibreTY sound key, and Cookie uses the same account and AIs."),
    pending ? null : h("p", {}, h("a", { className: "button big", href: "/?next=cookie" }, "Sign in with your sound key"))));
}

async function boot() {
  speakButton();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  try { me = await api<Me>("/api/me"); }
  catch (e: any) { if (e.status === 401) return signInView(); $("view").replaceChildren(h("p", { className: "bad" }, e.message)); return; }
  if (!me.member) return signInView(true);
  try { await loadItems(); } catch (e: any) { toast(e.message, true); }
  if (!me.owner && tab === "restaurant") tab = "today";
  $("restaurant-tab").hidden = !me.owner;
  $("tabs").hidden = false;
  for (const b of document.querySelectorAll<HTMLButtonElement>("#tabs button")) b.onclick = () => { tab = b.dataset.tab as Tab; history.replaceState(null, "", location.pathname + `?view=${tab}`); render(); };
  render();
  if (params.get("assist")) { history.replaceState(null, "", location.pathname + `?view=${tab}`); voiceSheet(() => render()); }
  checkDue();
  setInterval(checkDue, 30_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loadItems().then(() => { checkDue(); if (tab !== "chat" && tab !== "restaurant") render(); }).catch(() => {}); });
}
boot();
