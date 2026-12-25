// Qoin.me: makes the one Finux master key, a SINE4 v3 key sound, plus a backup file locked
// with the user's password (saved to Google Drive or anywhere). Writing the 25 words on
// paper is optional.
import * as S from './mqoin/sine4.js';
import { servicesFor } from './master.js';
import * as B from './backup.js';

const $ = (id) => document.getElementById(id);
const screens = ['home', 'tone', 'pw', 'phrase', 'confirm', 'busy', 'done', 'check'];
const show = (id) => { for (const s of screens) $(s).hidden = s !== id; window.scrollTo(0, 0); };
const NAMES = ['Liberation', 'Change', 'Freedom', 'Undoing', 'Repair', 'Connection', 'Expression', 'Intuition', 'Unity'];
const tick = () => new Promise((r) => setTimeout(r, 50));
const cap = (m) => m.charAt(0).toUpperCase() + m.slice(1) + (/[.!?]$/.test(m) ? '' : '.');

let state = null;   // { tone, seed, phrase, body, wav, url, backup, paper }
let saving = null;  // which save is waiting for the phone's save screen
const saves = { sound: 0, backup: 0 };

function wipe() {
  if (state) {
    state.seed?.fill(0);
    state.wav?.fill(0);
    if (state.url) URL.revokeObjectURL(state.url);
  }
  state = null; saving = null; saves.sound = saves.backup = 0;
  for (const id of ['words', 'asks', 'ids-made', 'done-words', 'ids-checked']) $(id).textContent = '';
  $('player').removeAttribute('src');
  $('pw1').value = $('pw2').value = $('bpw').value = '';
}

function fillWords(ol, phrase) {
  ol.textContent = '';
  for (const w of phrase.split(' ')) { const li = document.createElement('li'); li.textContent = w; ol.append(li); }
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
    b.onclick = () => {
      state = { tone: i, seed: S.newSeed(), phrase: S.newPhrase() };
      $('pw-err').hidden = true;
      show('pw');
    };
    box.append(b);
  });
  show('tone');
};

// Main way: a password-locked backup, nothing to write down.
$('go-make-pw').onclick = async () => {
  const pw = $('pw1').value, err = $('pw-err');
  err.hidden = true;
  const problem = pw !== $('pw2').value ? 'The two passwords are not the same.' : B.passwordProblem(pw);
  if (problem) { err.textContent = problem; err.hidden = false; return; }
  state.paper = false;
  await makeKey(pw);
};

// Paper way: write the 25 words down and check three of them.
$('go-words').onclick = () => {
  state.paper = true;
  fillWords($('words'), state.phrase);
  $('wrote').checked = false; $('go-confirm').disabled = true;
  show('phrase');
};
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
  await makeKey(null);
};

async function makeKey(password) {
  $('busy-title').textContent = 'Making your key';
  show('busy');
  await tick();
  try {
    state.body = await S.lockSeed(state.seed, state.phrase, state.tone);
    state.wav = S.toWav(S.render('key', state.body));
    const { samples, rate } = S.fromWav(state.wav);
    const back = S.decode('key', samples, rate);
    if (!back.every((v, i) => v === state.body[i])) throw new Error('the key sound did not read back');
    if (password) {
      state.backup = await B.seal(state, password); // seal() checks it opens again
    }
    $('pw1').value = $('pw2').value = '';
    state.url = URL.createObjectURL(new Blob([state.wav], { type: 'audio/wav' }));
    $('player').src = state.url;
    idCards($('ids-made'), state.seed, state.tone);
    $('backup-box').hidden = !state.backup;
    for (const id of ['saved', 'saved-backup', 'done-words']) $(id).hidden = true;
    $('save').textContent = 'Save key sound';
    $('save-backup').textContent = 'Save backup to Google Drive';
    $('show-words').hidden = !!state.paper;
    $('save').className = state.backup ? 'ghost' : 'gold';
    show('done');
  } catch (e) {
    $('home-err').textContent = `Something went wrong making the key: ${e.message}`;
    $('home-err').hidden = false;
    wipe(); show('home');
  }
}

// ---------- saving ----------
function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function saveBytes(what, name, bytes, mime) {
  saving = what;
  if (window.QoinBridge) {
    window.QoinBridge.saveFile(name, b64(bytes), mime);
  } else {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    window.qoinSaved(true);
  }
}
const soundName = (tone) => `qoin-me-key-${S.SOLFEGGIO[tone]}hz.wav`;
$('save').onclick = () => saveBytes('sound', soundName(state.tone), state.wav, 'audio/wav');
$('save-backup').onclick = () => saveBytes('backup', 'qoin-me-backup.json', new TextEncoder().encode(state.backup), 'application/json');
$('save-restored').onclick = () => saveBytes('restored', soundName(restored.tone), restored.wav, 'audio/wav');

window.qoinSaved = (ok) => {
  const what = saving; saving = null;
  if (!ok || !what) return;
  if (what === 'restored') { $('saved-restored').textContent = 'Saved.'; $('saved-restored').hidden = false; return; }
  saves[what]++;
  const [p, b] = what === 'sound' ? ['saved', 'save'] : ['saved-backup', 'save-backup'];
  $(p).textContent = what === 'sound'
    ? (state.backup ? 'Key sound saved.' : (saves.sound === 1 ? 'Saved. Now save a second copy in another place.' : `Saved ${saves.sound} copies.`))
    : (saves.backup === 1 ? 'Backup saved. Remember your password: it is not stored anywhere.' : `Backup saved ${saves.backup} times.`);
  $(p).hidden = false;
  $(b).textContent = what === 'sound' ? 'Save another copy of the key sound' : 'Save the backup again';
};

$('show-words').onclick = () => {
  const ol = $('done-words');
  if (ol.hidden) { fillWords(ol, state.phrase); ol.hidden = false; $('show-words').textContent = 'Hide the words'; }
  else { ol.textContent = ''; ol.hidden = true; $('show-words').textContent = 'Show my 25 words (optional)'; }
};

$('finish').onclick = () => {
  const missing = state.backup
    ? (saves.backup === 0 ? 'You haven\'t saved the backup yet. Without it, or the key sound and its 25 words, this key is gone. Leave anyway?' : '')
    : (saves.sound === 0 ? 'You haven\'t saved the key sound yet. Without it, this key is gone. Leave anyway?' : '');
  if (missing && !confirm(missing)) return;
  wipe(); show('home');
};

// ---------- restore / check ----------
let checkFile = null, backupText = null, restored = null, mode = 'backup';
function setMode(m) {
  mode = m;
  $('mode-backup').className = m === 'backup' ? 'on' : '';
  $('mode-words').className = m === 'words' ? 'on' : '';
  $('by-backup').hidden = m !== 'backup';
  $('by-words').hidden = m !== 'words';
  $('check-err').hidden = true;
}
$('mode-backup').onclick = () => setMode('backup');
$('mode-words').onclick = () => setMode('words');
$('go-check').onclick = () => {
  wipe(); checkFile = backupText = null; clearRestored();
  for (const id of ['file', 'bfile']) $(id).value = '';
  $('file-info').textContent = $('bfile-info').textContent = ''; $('check-words').value = '';
  setMode('backup');
  show('check');
};
function clearRestored() {
  if (restored) restored.wav.fill(0);
  restored = null;
  $('save-restored').hidden = true; $('saved-restored').hidden = true;
}
$('file').onchange = async () => {
  const f = $('file').files[0];
  checkFile = f ? new Uint8Array(await f.arrayBuffer()) : null;
  $('file-info').textContent = f ? `${f.name}, ${(f.size / 1024).toFixed(0)} KB` : '';
};
$('bfile').onchange = async () => {
  const f = $('bfile').files[0];
  backupText = f ? await f.text() : null;
  $('bfile-info').textContent = f ? `${f.name}, ${(f.size / 1024).toFixed(1)} KB` : '';
};
$('go-open').onclick = async () => {
  const err = $('check-err'); err.hidden = true; $('ids-checked').textContent = ''; clearRestored();
  try {
    let seed, tone, body;
    if (mode === 'backup') {
      if (!backupText) throw new Error('pick the backup file first');
      if (!$('bpw').value) throw new Error('type the backup password');
      $('busy-title').textContent = 'Opening your backup'; show('busy'); await tick();
      const r = await B.open(backupText, $('bpw').value).finally(() => show('check'));
      seed = r.seed; body = r.body; tone = body[0];
      $('bpw').value = '';
      // Make the key sound again from the backup, so a lost sound file can be replaced.
      restored = { tone, wav: S.toWav(S.render('key', body)) };
      $('save-restored').hidden = false;
    } else {
      if (!checkFile) throw new Error('pick the key sound first');
      const phrase = S.normalizePhrase($('check-words').value);
      const { samples, rate } = S.fromWav(checkFile);
      body = S.decode('key', samples, rate);
      $('busy-title').textContent = 'Opening your key'; show('busy'); await tick();
      seed = await S.unlockSeed(body, phrase).finally(() => show('check'));
      tone = body[0];
      $('check-words').value = '';
    }
    idCards($('ids-checked'), seed, tone);
    seed.fill(0);
  } catch (e) {
    err.textContent = cap(e.message);
    err.hidden = false;
  }
};

for (const b of document.querySelectorAll('.back')) b.onclick = () => { wipe(); clearRestored(); show('home'); };

// The phone's back button: back to the start screen, or close the app from there.
window.qoinBack = () => {
  if (!$('home').hidden) return false;
  if (!$('busy').hidden) return true;
  if (!$('done').hidden) { $('finish').click(); return true; }
  wipe(); clearRestored(); show('home');
  return true;
};
show('home');
