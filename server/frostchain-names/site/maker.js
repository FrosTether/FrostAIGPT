import { validName } from '../address.js';
import { wavSamples } from '../../../assets/frosted/demodulate.js';
import { toOpus } from '../../../assets/frosted/opus.js';
import { longEnough, makePair, openFrost, openSpend, saveAgain, suggestPassword, tapeOf, tapeWav, withWallet } from '../soundkey.js';
import { backUp, deleteBackup, openBackup } from './backup.js';
import { canUsePasskeys, newPasskey, unlock } from './passkey.js';
import { contactProblem, newWallet, startHeight, wowneroJson } from '../wallet.js';

const $ = (id) => document.getElementById(id);
let me = null, password = '', passkeys = canUsePasskeys(), byPasskey = false, newest, files = null, spendSamples = null, backedUp = false, saved = new Set(), busy = false;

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
  showLock();
});
function showLock() {
  const old = from() === 'old';
  $('passwords').hidden = passkeys;
  $('restoreBox').hidden = !old || !passkeys;
  $('lockHint').hidden = !passkeys;
  $('lockHint').textContent = old ? 'Your fingerprint, face or screen lock opens it.' : 'No password. You’ll make a passkey, and your fingerprint, face or screen lock opens both files.';
  $('go').textContent = !old ? 'Make my files' : passkeys ? 'Open with my passkey' : 'Open with password';
  $('how').textContent = !passkeys ? 'Use a passkey instead' : old ? 'It has a password' : 'Use passwords instead';
  $('how').hidden = !canUsePasskeys();
}
$('how').onclick = () => { passkeys = !passkeys; showLock(); };
showLock();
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
  $('backup').hidden = !byPasskey;
  showClaim();
  showWallet();
}
/** Taking a name needs new files saved and, with a passkey, a backup. */
function showClaim() {
  const owned = !$('release').hidden;
  $('claim').disabled = (!!files && saved.size < 2) || (byPasskey && !backedUp && !owned);
}
/** Backs up without another passkey prompt. A failure shows next to the button and stops nothing else. */
async function refreshBackup() {
  if (!byPasskey) return;
  $('backup').hidden = false; say('backupStatus', 'Backing up…');
  try { await backUp(password, me, spendSamples); backedUp = true; say('backupStatus', 'Backed up and checked.'); }
  catch (e) { say('backupStatus', e.message, true); }
  showClaim();
}

function showWallet() {
  $('wallet').hidden = !me.wallet;
  $('relock').hidden = !canUsePasskeys();
  $('relock').textContent = byPasskey ? 'Add a spare passkey' : 'Swap its password for a passkey';
  if (!me.wallet) return;
  $('made').textContent = new Date(me.wallet.made).toLocaleDateString(undefined, { dateStyle: 'long' });
  $('note').value = me.wallet.note;
  $('contacts').replaceChildren(...me.wallet.contacts.map((contact) => {
    const row = document.createElement('li'), text = document.createElement('span'), name = document.createElement('b'), remove = document.createElement('button');
    name.textContent = contact.name;
    text.append(name, ' ', contact.address);
    Object.assign(remove, { type: 'button', className: 'quiet', textContent: 'Remove', ariaLabel: 'Remove ' + contact.name });
    remove.onclick = () => change({ contacts: me.wallet.contacts.filter((c) => c !== contact) });
    row.append(text, remove);
    return row;
  }));
}
/** Changes the open wallet on the page. The person still has to save the file. */
const change = (part) => run('walletStatus', 'Changing…', async () => {
  me = await withWallet(me, { note: $('note').value, ...part });
  showWallet();
  return 'Changed. Save the wallet file to keep it. The copy you had before still has the old version.';
});
$('addContact').onclick = async () => {
  const name = $('contactName').value.trim(), address = $('contactAddress').value.trim();
  const why = await contactProblem(name, address);
  if (why) return say('walletStatus', why, true);
  await change({ contacts: [...me.wallet.contacts, { name, address }] });
  if (!$('walletStatus').classList.contains('bad')) $('contactName').value = $('contactAddress').value = '';
};
const saveWallet = (where) => run(where, 'Making the file…', async () => {
  if (me.wallet && $('note').value !== me.wallet.note) me = await withWallet(me, { note: $('note').value });
  save(await frostFile(await saveAgain(me, password), me.address), (me.name || files?.name || 'my') + '.wallet');
  if (files) { saved.add('frost'); showClaim(); }
  await refreshBackup();
  return 'Saved. Keep this copy in place of the one you had.';
});
$('saveWallet').onclick = () => saveWallet('walletStatus');
const saveSetup = (name, text) => download(text, name + '.json', 'application/json');
$('watchOnly').onclick = () => saveSetup((me.name || 'my') + '-watch-only', wowneroJson(me.name, me));
$('fullWallet').onclick = () => saveSetup((me.name || 'my') + '-full-wallet', wowneroJson(me.name, me, wallet.spend));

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
  let spendPassword = $('spend').value;
  if (passkeys) {
    say('status', 'Follow the passkey prompts. The second one checks that it works.');
    ({ keys: [password, spendPassword], id: newest } = await newPasskey(name));
    say('status', 'Making your files…');
  } else if (!longEnough(password) || !longEnough(spendPassword)) throw new Error('Use at least 15 characters for each password.');
  byPasskey = passkeys;
  const pair = await makePair({ name, password, spendPassword, existing });
  spendSamples = wavSamples(pair.spendWav); backedUp = false;
  const spend = await asOpus(pair.spendWav, async (samples) => (await openSpend(samples, spendPassword, pair.person)).belongs);
  me = pair.person; saved = new Set();
  files = { spend, name }; hideKeys();
  $('passkeyNotice').hidden = !byPasskey; $('saveWav').hidden = byPasskey;
  $('files').hidden = false; $('again').hidden = $('release').hidden = $('backupSpend').hidden = true;
  showPerson(name);
  await refreshBackup();
  return byPasskey ? 'Both files are ready. Save them, then take the name.' : 'Both files are ready. Check that you have written down both passwords, save the files, then take the name.';
}

$('form').addEventListener('submit', (event) => {
  event.preventDefault();
  $('done').hidden = true;
  if (from() === 'old') return run('status', 'Opening your file…', async () => {
    if (me && !me.wownero && !$('spendbox').hidden) return make(await freeName(), me);
    const samples = await samplesOf($('file').files[0]);
    const key = passkeys ? (await unlock(['wallet']))[0] : $('password').value;
    try { me = await openFrost(samples, key); } catch (e) {
      throw passkeys && /^Wrong password/.test(e.message) ? new Error('That passkey doesn’t open this file. Pick another passkey, or choose “It has a password”.') : e;
    }
    password = key; byPasskey = passkeys; newest = undefined; spendSamples = null; backedUp = false; say('backupStatus', '');
    files = null; $('files').hidden = $('ready').hidden = $('backup').hidden = $('backupSpend').hidden = true; hideKeys();
    if (!me.wownero) {
      if (!$('name').value) $('name').value = me.name;
      $('spendbox').hidden = false; passkeys = canUsePasskeys(); showLock(); $('go').textContent = 'Add the addresses and make the spend file';
      return (me.address ? 'This file is from before Wownero addresses were added. Making a new pair gives you a Wownero address and a new Qoin address, so keep the old spend file too.' : 'This file has your identity but no receive addresses yet.')
        + (passkeys ? ' Press the button again to make a passkey and both files.' : ' Choose a password for a new spend file, then press the button again.') + ' Your messaging identity stays the same.';
    }
    const owned = await showOpened();
    return owned ? 'Opened. This name is already yours.' : 'Opened. Take the name when you’re ready.';
  });
  password = $('password').value;
  run('status', 'Making your files. This takes a few seconds…', async () => {
    const name = await freeName();
    return make(name);
  });
});

/** Shows an opened wallet and whether its name is already taken by it. */
async function showOpened() {
  const { ok, fotrId } = me.name ? await ask('/api/names/' + me.name) : {};
  const owned = ok && fotrId === me.fotrId;
  if (me.name) $('name').value = me.name;
  $('again').hidden = !!me.wallet; $('release').hidden = !owned;
  showPerson(me.name);
  if (owned) finish(`${location.origin}/${me.name}`);
  return owned;
}
$('restore').onclick = () => run('status', 'Follow the passkey prompt…', async () => {
  const [key] = await unlock(['wallet']), { me: found, tape } = await openBackup(key);
  me = found; password = key; byPasskey = true; newest = undefined; files = null; $('done').hidden = $('files').hidden = true; hideKeys();
  spendSamples = wavSamples(tapeWav(tape)); $('backupSpend').hidden = false;
  await showOpened();
  await refreshBackup(); // opening it changes its password too
  return 'Got your wallet back. Save both files again: the spend file under Backup, and the wallet file below it.';
});
$('backUp').onclick = () => run('backupStatus', 'Backing up…', async () => {
  if (me.wallet && $('note').value !== me.wallet.note) me = await withWallet(me, { note: $('note').value });
  await backUp(password, me, spendSamples); backedUp = true; showClaim();
  return 'Backed up and checked.';
});
$('backupSpend').onclick = () => run('backupStatus', 'Making the file…', async () => {
  const tape = tapeOf(spendSamples);
  save(await asOpus(tapeWav(tape), async (samples) => tapeOf(samples).every((b, i) => b === tape[i])), (me.name || 'my') + '.spend');
  return 'Saved. It still needs your passkey to open.';
});
$('deleteBackup').onclick = () => run('backupStatus', 'Deleting…', async () => {
  await deleteBackup(password); backedUp = false; showClaim();
  return 'Deleted. Your saved files are the only copies now.';
});

async function freeName() {
  const name = typedName(), why = await whyNot(name);
  if (why) throw new Error(why);
  return name;
}

const keep = (which) => { saved.add(which); showClaim(); };
const save = (file, name) => download(file.bytes, `${name}.${file.ext}`, file.type);
$('saveFrost').onclick = () => saveWallet('status');
$('saveWav').onclick = () => run('status', 'Making the file…', async () => { download(await saveAgain(me, password), files.name + '.wallet.wav', 'audio/wav'); return 'Saved.'; });
$('saveSpend').onclick = () => { save(files.spend, files.name + '.spend'); keep('spend'); };
$('again').onclick = () => saveWallet('status');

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
  wallet = null; $('spendKeys').hidden = $('keys').hidden = true;
  for (const id of ['walletAddress', 'walletSpend', 'walletView', 'walletHeight']) $(id).textContent = '';
}
// A file opens with one key, so a new passkey gets a new copy of each file: first the wallet file, then the spend
// file. The name, the addresses and the money stay the same, and the old copies still open the old way.
$('relock').onclick = () => run('walletStatus', 'Follow the passkey prompts…', async () => {
  const before = password, spare = byPasskey, made = await newPasskey((me.name || 'my') + (spare ? '-spare' : ''));
  [password] = made.keys;
  try { save(await frostFile(await saveAgain(me, password), me.address), (me.name || 'my') + (spare ? '.spare' : '') + '.wallet'); } catch (e) { password = before; throw e; }
  // Each passkey has its own backup, and this one still needs a copy of the spend file.
  newest = made.id; byPasskey = true; spendSamples = null; backedUp = false; $('backup').hidden = false; $('backupSpend').hidden = true;
  say('backupStatus', 'Not backed up for the new passkey yet. Do the spend file below and it happens by itself.'); showClaim(); $('relock').textContent = 'Add a spare passkey'; $('saveWav').hidden = true;
  return (spare ? 'Saved a copy for your new passkey. Keep the old copy too; it still opens with the old passkey.'
    : 'Saved with your passkey. The copy you had still opens with its password, so delete it once this one works.')
    + ' Your name and addresses are the same. Now open your spend file below and save a copy of it for the new passkey.';
});
$('relockSpend').onclick = () => run('checked', 'Follow the passkey prompt…', async () => {
  const [key] = await unlock(['spend'], newest);
  if (key === wallet.key) throw new Error('This file already opens with that passkey. Pick the other one, or add a spare passkey to your wallet file first.');
  const file = await asOpus(await wallet.reseal(key), async (samples) => (await openSpend(samples, key, me)).belongs);
  if (newest) { spendSamples = await samplesOf(new Blob([file.bytes])); await refreshBackup(); }
  save(file, (me.name || 'my') + (wallet.withPasskey ? '.spare' : '') + '.spend');
  return wallet.withPasskey ? 'Saved a copy for the other passkey. Keep both copies.' : 'Saved with your passkey. The copy you had still opens with its password, so delete it once this one works.';
});
$('check').onclick = () => openSpendFile(false);
$('checkPasskey').onclick = () => openSpendFile(true);
$('checkPasskey').hidden = !canUsePasskeys();
const openSpendFile = (withPasskey) => run('checked', 'Opening…', async () => {
  hideKeys();
  if (!me?.address) throw new Error('Open your wallet file first.');
  const samples = await samplesOf($('spendfile').files[0]);
  const key = withPasskey ? (await unlock(['spend']))[0] : $('spendpass').value;
  const { belongs, wownero, made, reseal } = await openSpend(samples, key, me).catch((e) => {
    throw withPasskey && /^Wrong password/.test(e.message) ? new Error('That passkey doesn’t open this file. Pick another passkey, or type its password.') : e;
  });
  if (!belongs) throw new Error('This spend file is for different addresses.');
  if (withPasskey && byPasskey && !newest && !spendSamples) { spendSamples = samples; await refreshBackup(); }
  if (wownero) {
    wallet = { ...wownero, made, reseal, key, withPasskey }; $('relockSpend').hidden = !canUsePasskeys();
    $('relockSpend').textContent = withPasskey ? 'Save a copy for my other passkey' : 'Swap its password for my passkey'; $('spendKeys').hidden = false;
    if (!me.wallet) { // a file from before the wallet part, which the spend file can complete
      me = await withWallet(me, newWallet(wownero.view, made)); showWallet();
      return 'They belong together. Your wallet file was missing its wallet part, so I added it. Save the wallet file again to keep it.';
    }
  }
  return 'They belong together. This file can spend what those addresses receive.';
});
$('reveal').onclick = () => {
  $('walletAddress').textContent = wallet.address; $('walletSpend').textContent = wallet.spend; $('walletView').textContent = wallet.view;
  $('walletDate').textContent = new Date(wallet.made - 86_400_000).toISOString().slice(0, 10); // a day early, for time zones
  $('walletHeight').textContent = startHeight(wallet.made);
  $('keys').hidden = false;
};

// Links from the app and from free names arrive as /#name.
const wanted = decodeURIComponent(location.hash.slice(1));
if (validName(wanted)) { $('name').value = wanted; $('name').dispatchEvent(new Event('input')); }
