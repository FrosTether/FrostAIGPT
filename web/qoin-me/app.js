// Qoin.me: makes the one Finux master key, a SINE4 v3 key sound locked with 25 words.
import * as S from './mqoin/sine4.js';
import { servicesFor } from './master.js';

const $ = (id) => document.getElementById(id);
const screens = ['home', 'tone', 'phrase', 'confirm', 'busy', 'done', 'check'];
const show = (id) => { for (const s of screens) $(s).hidden = s !== id; window.scrollTo(0, 0); };
const NAMES = ['Liberation', 'Change', 'Freedom', 'Undoing', 'Repair', 'Connection', 'Expression', 'Intuition', 'Unity'];

let state = null; // { tone, seed, phrase, wav, asks }
function wipe() {
  if (state) {
    state.seed?.fill(0);
    state.wav?.fill(0);
    if (state.url) URL.revokeObjectURL(state.url);
  }
  state = null;
  $('words').textContent = '';
  $('asks').textContent = '';
  $('ids-made').textContent = '';
  $('player').removeAttribute('src');
}

function idCards(el, seed, tone) {
  const s = servicesFor(seed);
  el.textContent = '';
  const add = (label, value) => {
    const d = document.createElement('div'); d.className = 'id';
    const sm = document.createElement('small'); sm.textContent = label;
    const c = document.createElement('code'); c.textContent = value;
    d.append(sm, c); el.append(d);
  };
  add('fOTR ID in Frosted and Frosted SMS', s.fotrId);
  add('Qoin wallet address (qoin.me, My.Qoin)', s.qoinAddress);
  add('Key tone', `${S.SOLFEGGIO[tone]} Hz`);
}

// ---------- make ----------
$('go-make').onclick = () => {
  wipe(); $('home-err').hidden = true;
  const box = $('tones'); box.textContent = '';
  S.SOLFEGGIO.forEach((hz, i) => {
    const b = document.createElement('button');
    const big = document.createElement('b'); big.textContent = hz;
    const small = document.createElement('span'); small.textContent = `Hz · ${NAMES[i]}`;
    b.append(big, small);
    b.onclick = () => startPhrase(i);
    box.append(b);
  });
  show('tone');
};

function startPhrase(tone) {
  state = { tone, seed: S.newSeed(), phrase: S.newPhrase() };
  const ol = $('words'); ol.textContent = '';
  for (const w of state.phrase.split(' ')) { const li = document.createElement('li'); li.textContent = w; ol.append(li); }
  $('wrote').checked = false; $('go-confirm').disabled = true;
  show('phrase');
}
$('wrote').onchange = () => { $('go-confirm').disabled = !$('wrote').checked; };
$('go-phrase').onclick = () => show('phrase');

$('go-confirm').onclick = () => {
  const picks = new Set();
  const r = new Uint8Array(16);
  while (picks.size < 3) { crypto.getRandomValues(r); for (const v of r) { if (v < 250 && picks.size < 3) picks.add(v % 25); } }
  state.asks = [...picks].sort((a, b) => a - b);
  const box = $('asks'); box.textContent = '';
  for (const i of state.asks) {
    const l = document.createElement('label'); l.textContent = `Word ${i + 1}`;
    const inp = document.createElement('input');
    Object.assign(inp, { type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: false });
    inp.dataset.i = i;
    l.append(inp); box.append(l);
  }
  $('confirm-err').hidden = true;
  show('confirm');
};

$('go-lock').onclick = async () => {
  const words = state.phrase.split(' ');
  const wrong = [...$('asks').querySelectorAll('input')].filter((inp) => inp.value.trim().toLowerCase() !== words[+inp.dataset.i]);
  if (wrong.length) {
    $('confirm-err').textContent = `Word ${+wrong[0].dataset.i + 1} doesn't match. Check your paper, or show the words again.`;
    $('confirm-err').hidden = false;
    return;
  }
  $('busy-title').textContent = 'Locking your key';
  show('busy');
  await new Promise((r) => setTimeout(r, 50));
  try {
    const body = await S.lockSeed(state.seed, state.phrase, state.tone);
    // Prove the sound reads back and unlocks before anyone relies on it.
    state.wav = S.toWav(S.render('key', body));
    const { samples, rate } = S.fromWav(state.wav);
    const back = S.decode('key', samples, rate);
    if (!back.every((v, i) => v === body[i])) throw new Error('the key sound did not read back');
    state.phrase = null; // the words now live only on their paper
    state.url = URL.createObjectURL(new Blob([state.wav], { type: 'audio/wav' }));
    $('player').src = state.url;
    idCards($('ids-made'), state.seed, state.tone);
    $('saved').hidden = true;
    $('save').textContent = 'Save key sound';
    show('done');
  } catch (e) {
    alertBox(`Something went wrong making the key: ${e.message}`);
    show('home');
    wipe();
  }
};

function alertBox(msg) { $('home-err').textContent = msg; $('home-err').hidden = false; }

// ---------- save ----------
let saves = 0;
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
$('save').onclick = () => {
  const name = `qoin-me-key-${S.SOLFEGGIO[state.tone]}hz.wav`;
  if (window.QoinBridge) {
    window.QoinBridge.saveFile(name, b64(state.wav));
  } else {
    const a = document.createElement('a'); a.href = state.url; a.download = name; a.click();
    window.qoinSaved(true);
  }
};
window.qoinSaved = (ok) => {
  if (!ok) return;
  saves++;
  $('saved').textContent = saves === 1 ? 'Saved. Now save a second copy in another place.' : `Saved ${saves} copies.`;
  $('saved').hidden = false;
  $('save').textContent = 'Save another copy';
};
$('finish').onclick = () => {
  if (saves === 0 && !confirm('You haven\'t saved the key sound yet. Without it, this key is gone. Leave anyway?')) return;
  saves = 0; wipe(); show('home');
};

// ---------- check ----------
let checkFile = null;
$('go-check').onclick = () => {
  wipe(); checkFile = null;
  $('file').value = ''; $('file-info').textContent = ''; $('check-words').value = '';
  $('check-err').hidden = true; $('ids-checked').textContent = '';
  show('check');
};
$('file').onchange = async () => {
  const f = $('file').files[0];
  checkFile = f ? new Uint8Array(await f.arrayBuffer()) : null;
  $('file-info').textContent = f ? `${f.name}, ${(f.size / 1024).toFixed(0)} KB` : '';
};
$('go-open').onclick = async () => {
  const err = $('check-err'); err.hidden = true; $('ids-checked').textContent = '';
  try {
    if (!checkFile) throw new Error('pick the key sound first');
    const phrase = S.normalizePhrase($('check-words').value);
    const { samples, rate } = S.fromWav(checkFile);
    const body = S.decode('key', samples, rate);
    $('busy-title').textContent = 'Opening your key'; show('busy');
    await new Promise((r) => setTimeout(r, 50));
    const seed = await S.unlockSeed(body, phrase).finally(() => show('check'));
    idCards($('ids-checked'), seed, body[0]);
    seed.fill(0);
    $('check-words').value = '';
  } catch (e) {
    err.textContent = e.message.charAt(0).toUpperCase() + e.message.slice(1) + '.';
    err.hidden = false;
  }
};

for (const b of document.querySelectorAll('.back')) b.onclick = () => { wipe(); show('home'); };
show('home');

// The phone's back button: back to the start screen, or close the app from there.
window.qoinBack = () => {
  if (!$('home').hidden) return false;
  if (!$('busy').hidden) return true;
  if (!$('done').hidden) { $('finish').click(); return true; }
  wipe(); show('home');
  return true;
};
