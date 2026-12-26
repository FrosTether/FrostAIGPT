import { validName } from '../address.js';
import { wavSamples } from '../demodulate.js';
import { toOpus } from '../ogg.js';
import { checkSpend, longEnough, makePair, openFrost, saveAgain, suggestPassword } from '../soundkey.js';

const $ = (id) => document.getElementById(id);
let me = null, password = '', files = null, saved = new Set(), busy = false;

const REASONS = {
  taken: 'Someone already has that name. Choose another.', reserved: 'That name is kept back. Choose another.', released: 'That name is taken.',
  bad_name: 'Use lowercase letters, numbers and hyphens inside the name.', wrong_clock: 'This device’s clock is wrong. Set it to automatic and try again.',
  too_many: 'Too many tries from here today. Try again tomorrow.', stale: 'That was already sent. Reload the page and try again.',
};
const say = (id, text, bad = false) => { $(id).textContent = text; $(id).classList.toggle('bad', bad); };
const from = () => document.querySelector('input[name=from]:checked').value;
const typedName = () => $('name').value.trim().toLowerCase().replace(/\.(frostchain|qoin\.me|frost\.me)$/, '');

async function ask(path, options) {
  let reply;
  try { reply = await fetch(path, options); } catch { throw new Error('Can’t reach the site. Check your connection.'); }
  const body = await reply.json().catch(() => ({}));
  return { ok: reply.ok, status: reply.status, ...body };
}

/** '' when the name is free, otherwise why not. */
async function whyNot(name) {
  if (!validName(name)) return REASONS.bad_name;
  const { ok, status, error } = await ask('/api/names/' + name);
  return status === 404 ? '' : ok ? REASONS.taken : REASONS[error] || 'Couldn’t check that name. Try again.';
}

let timer, asked = 0;
$('name').addEventListener('input', () => {
  clearTimeout(timer);
  const name = typedName(), mine = ++asked;
  if (!name) return say('free', 'You get one name, and it can’t be changed later.');
  timer = setTimeout(async () => {
    const why = await whyNot(name).catch((e) => e.message);
    if (mine === asked) say('free', why || `${name}.frostchain is free. You get one name, and it can’t be changed later.`, !!why);
  }, 350);
});

for (const radio of document.querySelectorAll('input[name=from]')) radio.addEventListener('change', () => {
  $('old').hidden = from() !== 'old';
  $('spendbox').hidden = from() === 'old';
  $('go').textContent = from() === 'old' ? 'Open my file' : 'Make my files';
});
$('suggest').onclick = () => { $('password').value = suggestPassword(); $('spend').value = suggestPassword(); };

/** Any sound file the browser can play, as one channel at 48 kHz. */
async function samplesOf(file) {
  if (!file) throw new Error('Choose the file first.');
  if (file.size > 80e6) throw new Error('That file is too big to be one of these.');
  let sound;
  try { sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error('This browser can’t read that sound file.'); }
  const mix = new Float32Array(sound.length);
  for (let c = 0; c < sound.numberOfChannels; c++) sound.getChannelData(c).forEach((v, i) => { mix[i] += v; });
  return mix;
}

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function run(where, message, work) {
  if (busy) return;
  busy = true; say(where, message);
  await new Promise((r) => setTimeout(r, 30)); // let the message show before the heavy work starts
  try { say(where, (await work()) || ''); } catch (e) { say(where, e.message, true); } finally { busy = false; }
}

function showPerson(name) {
  $('ready').hidden = false;
  $('who').textContent = name ? name + '.frostchain' : 'Your address';
  $('address').textContent = me.address;
  $('fotr').textContent = me.fotrId;
  $('claim').disabled = !!files && saved.size < 2;
}

async function make(name, existing) {
  const spendPassword = $('spend').value;
  const pair = await makePair({ name, password, spendPassword, existing });
  // A real .opus where the browser can write one, but only after reading the key back out of it.
  let spend = { bytes: pair.spendWav, ext: 'wav', type: 'audio/wav' };
  try {
    const opus = await toOpus(wavSamples(pair.spendWav));
    if (opus && await checkSpend(await samplesOf(new Blob([opus])), spendPassword, pair.person.address)) spend = { bytes: opus, ext: 'opus', type: 'audio/ogg' };
  } catch { /* the WAV holds the same key */ }
  me = pair.person; saved = new Set();
  files = { frost: pair.frostWav, spend, name };
  $('files').hidden = false; $('again').hidden = true; $('release').hidden = true;
  showPerson(name);
  return 'Both files are ready. Check that you have written down both passwords, save the files, then take the name.';
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  $('done').hidden = true;
  if (from() === 'old') return run('status', 'Opening your file…', async () => {
    if (me && !me.address && !$('spendbox').hidden) return make(await freeName(), me);
    password = $('password').value;
    me = await openFrost(await samplesOf($('file').files[0]), password);
    files = null; $('files').hidden = true;
    if (!me.address) {
      if (!$('name').value) $('name').value = me.name;
      $('spendbox').hidden = false; $('go').textContent = 'Add an address and make the spend file';
      return 'This file has your identity but no receive address yet. Choose a password for a new spend file, then press the button again. Your messaging identity stays the same.';
    }
    const { ok, fotrId } = me.name ? await ask('/api/names/' + me.name) : {};
    const owned = ok && fotrId === me.fotrId;
    if (me.name) $('name').value = me.name;
    showPerson(me.name);
    $('again').hidden = false; $('release').hidden = !owned;
    if (owned) finish(`${location.origin}/${me.name}`);
    return owned ? 'Opened. This name is already yours.' : 'Opened. Take the name when you’re ready.';
  });
  password = $('password').value;
  run('status', 'Making your files. This takes a few seconds…', async () => {
    const name = await freeName();
    if (!longEnough(password) || !longEnough($('spend').value)) throw new Error('Use at least 15 characters for each password.');
    return make(name);
  });
});

async function freeName() {
  const name = typedName(), why = await whyNot(name);
  if (why) throw new Error(why);
  return name;
}

const keep = (which) => { saved.add(which); $('claim').disabled = saved.size < 2; };
$('saveFrost').onclick = () => { download(files.frost, files.name + '.frost.wav', 'audio/wav'); keep('frost'); };
$('saveSpend').onclick = () => { download(files.spend.bytes, `${files.name}.spend.${files.spend.ext}`, files.spend.type); keep('spend'); };
$('again').onclick = () => run('status', 'Making a clean copy…', async () => { download(await saveAgain(me, password), (me.name || 'my') + '.frost.wav', 'audio/wav'); return 'Saved. This copy opens in the app.'; });

function finish(url) {
  $('done').hidden = false; $('link').href = url; $('link').textContent = url.replace('https://', '');
}

const submit = async (action, name) => {
  const reply = await ask('/api/names', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(me.request(action, name)) });
  if (reply.error === 'already_named') throw new Error(`This identity already has a name: ${reply.name}.frostchain.`);
  if (!reply.ok) throw new Error(REASONS[reply.error] || 'That didn’t work. Try again in a minute.');
  return reply;
};
$('claim').onclick = () => run('status', 'Taking the name…', async () => {
  const name = files?.name || typedName();
  if (!validName(name)) throw new Error(REASONS.bad_name);
  finish((await submit('claim', name)).url);
  $('release').hidden = false; me.name = name;
  $('done').scrollIntoView({ block: 'nearest' });
  return `${name}.frostchain is yours.`;
});
$('release').onclick = () => run('status', 'Taking your page down…', async () => {
  await submit('release', me.name); $('done').hidden = true; $('release').hidden = true;
  return 'Your page is down. The name stays yours, and “Take this name” puts the page back.';
});
$('share').onclick = async () => {
  try { await navigator.clipboard.writeText($('link').href); $('share').textContent = 'Copied'; } catch { $('share').textContent = 'Press and hold the link to copy it'; }
};
$('check').onclick = () => run('checked', 'Checking…', async () => {
  if (!me?.address) throw new Error('Open your Frost file first.');
  if (!await checkSpend(await samplesOf($('spendfile').files[0]), $('spendpass').value, me.address)) throw new Error('This spend file is for a different address.');
  return 'They belong together. This file can spend what that address receives.';
});

// Links from the app and from free names arrive as /#name.
const wanted = decodeURIComponent(location.hash.slice(1));
if (validName(wanted)) { $('name').value = wanted; $('name').dispatchEvent(new Event('input')); }
