import { validName } from '../address.js';
import { wavSamples } from '../../../assets/frosted/demodulate.js';
import { toOpus } from '../../../assets/frosted/opus.js';
import { longEnough, makePair, openFrost, openSpend, saveAgain, suggestPassword } from '../soundkey.js';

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
  const { ok, status, error, fotrId } = await ask('/api/names/' + name);
  if (ok && from() === 'old' && fotrId === me?.fotrId) return ''; // already theirs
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
  $('who').textContent = name ? name + '.frostchain' : 'Your addresses';
  $('wownero').textContent = me.wownero; $('wowbox').hidden = !me.wownero;
  $('address').textContent = me.address;
  $('fotr').textContent = me.fotrId;
  $('claim').disabled = !!files && saved.size < 2;
}

// A real .opus where the browser can write one, but only after `check` has read the key back out of it.
async function asOpus(wav, check) {
  try {
    const opus = await toOpus(wavSamples(wav));
    if (opus && await check(await samplesOf(new Blob([opus])))) return { bytes: opus, ext: 'opus', type: 'audio/ogg' };
  } catch { /* the WAV holds the same key */ }
  return { bytes: wav, ext: 'wav', type: 'audio/wav' };
}
const frostFile = (wav, address) => asOpus(wav, async (samples) => (await openFrost(samples, password)).address === address);

async function make(name, existing) {
  const spendPassword = $('spend').value;
  const pair = await makePair({ name, password, spendPassword, existing });
  const frost = await frostFile(pair.frostWav, pair.person.address);
  const spend = await asOpus(pair.spendWav, async (samples) => (await openSpend(samples, spendPassword, pair.person)).belongs);
  me = pair.person; saved = new Set();
  files = { frost, spend, name, frostWav: pair.frostWav };
  $('saveWav').hidden = frost.ext === 'wav'; hideKeys();
  $('files').hidden = false; $('again').hidden = true; $('release').hidden = true;
  showPerson(name);
  return 'Both files are ready. Check that you have written down both passwords, save the files, then take the name.';
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  $('done').hidden = true;
  if (from() === 'old') return run('status', 'Opening your file…', async () => {
    if (me && !me.wownero && !$('spendbox').hidden) return make(await freeName(), me);
    password = $('password').value;
    me = await openFrost(await samplesOf($('file').files[0]), password);
    files = null; $('files').hidden = true; $('ready').hidden = true; hideKeys();
    if (!me.wownero) {
      if (!$('name').value) $('name').value = me.name;
      $('spendbox').hidden = false; $('go').textContent = 'Add the addresses and make the spend file';
      return (me.address ? 'This file is from before Wownero addresses were added. Making a new pair gives you a Wownero address and a new Qoin address, so keep the old spend file too.' : 'This file has your identity but no receive addresses yet.')
        + ' Choose a password for a new spend file, then press the button again. Your messaging identity stays the same.';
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
const save = (file, name) => download(file.bytes, `${name}.${file.ext}`, file.type);
$('saveFrost').onclick = () => { save(files.frost, files.name + '.frost'); keep('frost'); };
$('saveWav').onclick = () => download(files.frostWav, files.name + '.frost.wav', 'audio/wav');
$('saveSpend').onclick = () => { save(files.spend, files.name + '.spend'); keep('spend'); };
$('again').onclick = () => run('status', 'Making a clean copy…', async () => { save(await frostFile(await saveAgain(me, password), me.address), (me.name || 'my') + '.frost'); return 'Saved. This copy opens in the app.'; });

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
let wallet = null;
function hideKeys() {
  wallet = null; $('wallet').hidden = $('keys').hidden = true;
  for (const id of ['walletAddress', 'walletSpend', 'walletView']) $(id).textContent = '';
}
$('check').onclick = () => run('checked', 'Opening…', async () => {
  hideKeys();
  if (!me?.address) throw new Error('Open your Frost file first.');
  const { belongs, wownero, made } = await openSpend(await samplesOf($('spendfile').files[0]), $('spendpass').value, me);
  if (!belongs) throw new Error('This spend file is for different addresses.');
  if (wownero) { wallet = { ...wownero, made }; $('wallet').hidden = false; }
  return 'They belong together. This file can spend what those addresses receive.';
});
$('reveal').onclick = () => {
  $('walletAddress').textContent = wallet.address; $('walletSpend').textContent = wallet.spend; $('walletView').textContent = wallet.view;
  $('walletDate').textContent = new Date(wallet.made - 86_400_000).toISOString().slice(0, 10); // a day early, for time zones
  $('keys').hidden = false;
};

// Links from the app and from free names arrive as /#name.
const wanted = decodeURIComponent(location.hash.slice(1));
if (validName(wanted)) { $('name').value = wanted; $('name').dispatchEvent(new Event('input')); }
