// QoinWeaver page: shows, plays and verifies one block's Frostnote by FrostQoin's rules.
import { rules, frame, pcmSeconds, sha3, bytesToHex, hexToBytes, RATE, REWARD, CAP, MATURITY, SYNC_DIGEST, ZERO_VECTOR } from "/qoinweaver/core.mjs";

const $ = (id) => document.getElementById(id);
const els = { seed: $("seed"), err: $("seed-error"), canvas: $("weave"), phase: $("phase"), time: $("time"), scrub: $("scrub"),
  timeline: $("timeline"), listen: $("listen"), weave: $("weave-btn"), realtime: $("realtime"), bar: $("bar"), fill: $("bar-fill"),
  status: $("status"), facts: $("facts"), stages: document.querySelector("#stages tbody"), result: $("result"), digests: $("digests"),
  verdict: $("verdict"), wav: $("wav"), wavLink: $("wav-link") };
const ctx2d = els.canvas.getContext("2d");
const COLORS = ["#7fd8ff", "#4fb3e0", "#a98bff", "#ffbf5f", "#7fd8ff"];
const state = { seed: ZERO_VECTOR.seed, r: rules(ZERO_VECTOR.seed), t: 0, mode: "idle", audio: null, worker: null, wavUrl: null };

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const stageAt = (t) => state.r.stages.find((s) => t < s.to) ?? state.r.stages[4];
function setText(el, text, cls) { el.textContent = text; el.className = cls ?? ""; }
function fact(dl, name, value, mono) {
  const dt = document.createElement("dt"), dd = document.createElement("dd");
  dt.textContent = name; dd.textContent = value; if (mono) dd.className = "mono"; dl.append(dt, dd);
}

function showRules() {
  const r = state.r;
  els.facts.replaceChildren();
  fact(els.facts, "Carrier", `${r.carrierHz} Hz (left ear, from the nine Solfeggio tones)`);
  fact(els.facts, "Last beat", `${r.alphaHz.toFixed(2)} Hz (seed byte 24 picks 10.10 or 11.11)`);
  fact(els.facts, "Block reward", `${REWARD} QOIN, usable after ${MATURITY} blocks`);
  fact(els.facts, "Supply cap", `${CAP} QOIN`);
  fact(els.facts, "Sound", "48,000 Hz stereo, 16-bit, exactly 300 seconds");
  els.stages.replaceChildren(...r.stages.map((s) => {
    const tr = document.createElement("tr");
    for (const v of [`${s.from}–${s.to}`, s.name, `${s.left} Hz`, `${+s.right.toFixed(2)} Hz`]) { const td = document.createElement("td"); td.textContent = v; tr.append(td); }
    return tr;
  }));
  els.timeline.replaceChildren(...r.stages.map((s, i) => {
    const span = document.createElement("span"); span.style.width = `${((s.to - s.from) / 300) * 100}%`; span.style.background = COLORS[i]; return span;
  }));
}

function setSeed(hex) {
  try { hexToBytes(hex); } catch (e) { els.err.textContent = e.message; els.err.hidden = false; return false; }
  els.err.hidden = true;
  stopAll();
  state.seed = hex.toLowerCase(); state.r = rules(state.seed); els.seed.value = state.seed;
  els.result.hidden = true; els.wavLink.hidden = true; setText(els.status, "");
  if (state.wavUrl) { URL.revokeObjectURL(state.wavUrl); state.wavUrl = null; }
  showRules(); setTime(0);
  return true;
}

// ---- drawing ---------------------------------------------------------------
function noiseSource(second) {
  let x = (parseInt(state.seed.slice(0, 8), 16) ^ Math.imul(second + 1, 0x9e3779b1)) >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 * 2 - 1; };
}
function scramble(t) {
  if (t < 4 || t >= 296) return 0;
  if (t < 150) return 1 - 0.35 * ((t - 4) / 146);
  return 0.65 * (1 - (t - 150) / 146);
}
function draw() {
  const { width: w, height: h } = els.canvas, t = state.t, r = state.r;
  ctx2d.fillStyle = "rgba(3,10,16,0.35)"; ctx2d.fillRect(0, 0, w, h);
  const cx = w / 2, cy = h * 0.44, rad = Math.min(w, h) * 0.36, mix = scramble(t), rnd = noiseSource(Math.floor(t));
  const start = Math.min(Math.floor(t * RATE), 300 * RATE - 4800), partB = t >= 150;
  ctx2d.fillStyle = partB ? "#ffbf5f" : "#7fd8ff";
  for (let i = 0; i < 4800; i += 4) {
    const [l, rr] = frame(r, start + i);
    const x = l / 24576, y = rr / 24576, nx = rnd(), ny = rnd();
    ctx2d.fillRect(cx + rad * (x + (nx - x) * mix), cy - rad * (y + (ny - y) * mix), 1.6, 1.6);
  }
  // left-ear waveform strip
  ctx2d.strokeStyle = "rgba(127,216,255,0.55)"; ctx2d.beginPath();
  for (let i = 0; i < 480; i++) { const [l] = frame(r, start + i); const x = (i / 480) * w, y = h * 0.9 - (l / 24576) * h * 0.06; i ? ctx2d.lineTo(x, y) : ctx2d.moveTo(x, y); }
  ctx2d.stroke();
  const s = stageAt(t);
  ctx2d.fillStyle = "#8aa3b5"; ctx2d.font = "14px ui-monospace, Menlo, monospace";
  ctx2d.fillText(`L ${s.left} Hz   R ${+s.right.toFixed(2)} Hz   beat ${+(s.right - s.left).toFixed(2)} Hz`, 14, 22);
  if (t >= 296) {
    ctx2d.fillStyle = "#ffbf5f"; ctx2d.font = "bold 30px system-ui, sans-serif"; ctx2d.textAlign = "center";
    ctx2d.fillText(`${REWARD} QOIN`, cx, h * 0.8); ctx2d.textAlign = "start";
  }
}
function setTime(t) {
  state.t = Math.max(0, Math.min(300, t));
  els.scrub.value = String(state.t);
  els.time.textContent = `${fmt(state.t)} / 5:00`;
  const s = stageAt(state.t);
  els.phase.textContent = state.t < 4 ? "FrostSync · linked to the last block" : state.t >= 296 ? "FrostSync · reward resolved"
    : state.t < 150 ? `Part A · collecting · ${s.name}` : `Part B · resolving · ${s.name}`;
}
function loop() {
  if (state.mode === "listen" && state.audio) {
    const a = state.audio, t = a.from + (a.ctx.currentTime - a.at);
    if (t >= 300) stopListen(); else { setTime(t); feed(); }
  }
  draw();
  requestAnimationFrame(loop);
}

// ---- listening ---------------------------------------------------------------
function feed() {
  const a = state.audio;
  while (a.next < 300 && a.at + (a.next - a.from) < a.ctx.currentTime + 3) {
    const pcm = new Int16Array(pcmSeconds(state.r, a.next, 1).buffer);
    const buf = a.ctx.createBuffer(2, RATE, RATE), L = buf.getChannelData(0), R = buf.getChannelData(1);
    for (let i = 0; i < RATE; i++) { L[i] = pcm[2 * i] / 32768; R[i] = pcm[2 * i + 1] / 32768; }
    const src = a.ctx.createBufferSource(); src.buffer = buf; src.connect(a.gain);
    src.start(a.at + (a.next - a.from)); a.sources.push(src); a.next++;
    if (a.sources.length > 6) a.sources.shift();
  }
}
async function startListen() {
  stopWorker();
  const ctx = new AudioContext({ sampleRate: RATE });
  await ctx.resume();
  const gain = ctx.createGain(); gain.gain.value = 0.35; gain.connect(ctx.destination);
  const from = Math.floor(state.t >= 299 ? 0 : state.t);
  state.audio = { ctx, gain, from, next: from, at: ctx.currentTime + 0.15, sources: [] };
  state.mode = "listen"; els.listen.textContent = "Pause";
  feed();
}
function stopListen() {
  const a = state.audio; state.audio = null;
  if (a) { for (const s of a.sources) { try { s.stop(); } catch {} } a.ctx.close(); }
  if (state.mode === "listen") state.mode = "idle";
  els.listen.textContent = "Listen";
}

// ---- weaving -----------------------------------------------------------------
function worker() {
  if (!state.worker) state.worker = new Worker("/qoinweaver/worker.mjs", { type: "module" });
  return state.worker;
}
function stopWorker() {
  if (state.worker && state.mode === "weave") { state.worker.terminate(); state.worker = null; }
  if (state.mode === "weave") { state.mode = "idle"; els.weave.textContent = "Weave and verify"; els.bar.hidden = true; }
}
function stopAll() { stopListen(); stopWorker(); }
function startWeave() {
  stopListen();
  const w = worker(), real = els.realtime.checked, began = performance.now();
  state.mode = "weave"; els.weave.textContent = "Stop"; els.bar.hidden = false; els.fill.style.width = "0";
  els.result.hidden = true;
  setText(els.status, real ? "Weaving in real time: 150 seconds of Part A, then 150 of Part B." : "Weaving all 300 seconds and hashing each half…");
  w.onmessage = ({ data }) => {
    if (data.second) { setTime(data.second); els.fill.style.width = `${(data.second / 300) * 100}%`; }
    if (data.error) { setText(els.status, `Weaving stopped: ${data.error}`, "bad"); stopWorker(); }
    if (data.done) {
      state.mode = "idle"; els.weave.textContent = "Weave again"; els.bar.hidden = true; setTime(300);
      showResult(data.done, (performance.now() - began) / 1000);
    }
  };
  w.postMessage({ cmd: "weave", seed: state.seed, realtime: real });
}
function showResult({ partA, partB }, secs) {
  const sync = sha3(pcmSeconds(state.r, 0, 4)), tail = sha3(pcmSeconds(state.r, 296, 4));
  els.digests.replaceChildren();
  fact(els.digests, "Part A", partA, true);
  fact(els.digests, "Part B", partB, true);
  fact(els.digests, "FrostSync", sync, true);
  const linked = sync === SYNC_DIGEST && tail === SYNC_DIGEST;
  if (state.seed === ZERO_VECTOR.seed) {
    const ok = partA === ZERO_VECTOR.part_a && partB === ZERO_VECTOR.part_b && linked;
    setText(els.verdict, ok ? "Matches frost-qore's own test recording exactly, so this weaver follows the chain's rules." : "Does not match frost-qore's test recording. Please don't trust this result.", ok ? "good" : "bad");
  } else {
    setText(els.verdict, linked
      ? "These are the digests a node checks for this seed. Part A's digest is what the block header commits to. The opening and closing 4 seconds match every other block, which is what links each block to the one before it."
      : "The FrostSync doesn't match the chain's sync. Please don't trust this result.", linked ? "good" : "bad");
  }
  els.result.hidden = false;
  setText(els.status, `Woven in ${secs < 90 ? secs.toFixed(1) + " seconds" : fmt(secs)}.`);
}
function makeWav() {
  els.wav.disabled = true; setText(els.status, "Building the WAV…");
  const w = new Worker("/qoinweaver/worker.mjs", { type: "module" });
  w.onmessage = ({ data }) => {
    if (data.wavSecond) setText(els.status, `Building the WAV… ${Math.round((data.wavSecond / 300) * 100)}%`);
    if (data.error) { setText(els.status, `Couldn't build the WAV: ${data.error}`, "bad"); els.wav.disabled = false; w.terminate(); }
    if (data.wav) {
      if (state.wavUrl) URL.revokeObjectURL(state.wavUrl);
      state.wavUrl = URL.createObjectURL(data.wav);
      els.wavLink.href = state.wavUrl; els.wavLink.download = `qoinweaver-${state.seed.slice(0, 8)}.wav`;
      els.wavLink.hidden = false; els.wavLink.click();
      setText(els.status, "WAV ready."); els.wav.disabled = false; w.terminate();
    }
  };
  w.postMessage({ cmd: "wav", seed: state.seed });
}

// ---- wiring ------------------------------------------------------------------
$("example").addEventListener("click", () => setSeed(ZERO_VECTOR.seed));
$("random").addEventListener("click", () => setSeed(bytesToHex(crypto.getRandomValues(new Uint8Array(32)))));
els.seed.addEventListener("change", () => setSeed(els.seed.value));
els.scrub.addEventListener("input", () => { if (state.mode === "weave") return; const was = state.mode === "listen"; if (was) stopListen(); setTime(+els.scrub.value); });
els.listen.addEventListener("click", () => (state.mode === "listen" ? stopListen() : startListen().catch((e) => setText(els.status, `Couldn't play sound: ${e.message}`, "bad"))));
els.weave.addEventListener("click", () => (state.mode === "weave" ? (stopWorker(), setText(els.status, "Stopped.")) : startWeave()));
els.wav.addEventListener("click", makeWav);
setSeed(ZERO_VECTOR.seed);
requestAnimationFrame(loop);
