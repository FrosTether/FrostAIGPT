// Frosted: private messenger on XMPP. Chats use OMEMO (the Signal Protocol's double ratchet);
// your account and identity live in an fOTR sound key you can sign in with.
import { makeSoundKey, openSoundKey, wavToBase64, keyIdCode } from './fotr.js';

const converse = window.converse;
const bridge = window.FrostedBridge;
let api = null;

const bare = (jid) => String(jid || '').split('/')[0].toLowerCase();
const idFor = (jid) => localStorage.getItem('fotr_id:' + bare(jid)) || '';

function tellApp() {
  if (!bridge) return;
  const jid = api && api.connection.connected() ? bare(api.user.jid()) : '';
  bridge.setIdentity(jid, jid ? idFor(jid) : '');
}

converse.plugins.add('frosted-bridge', {
  initialize() {
    api = this._converse.api;
    api.listen.on('connected', tellApp);
    api.listen.on('reconnected', tellApp);
    api.listen.on('disconnected', tellApp);
  }
});

converse.initialize({
  assets_path: './converse/',
  view_mode: 'fullscreen',
  theme: 'frosted',
  dark_theme: 'frosted',
  i18n: 'en',
  omemo_default: true,            // end-to-end encryption on in every chat that supports it
  allow_registration: true,
  discover_connection_methods: true,
  show_connection_url_input: true,
  show_client_info: false,
  allow_url_history_change: false,
  allow_non_roster_messaging: true,
  auto_reconnect: true,
  persistent_store: 'IndexedDB',
  play_sounds: true,
  loglevel: 'warn',
  whitelisted_plugins: ['frosted-bridge']
});

// ---- fOTR sound key panel ----

const panel = document.createElement('div');
panel.className = 'fk-backdrop';
panel.hidden = true;
document.body.appendChild(panel);

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  kids.forEach((k) => e.append(k));
  return e;
}

function field(label, type, autocomplete) {
  const input = el('input', { type, autocomplete, className: 'fk-input', placeholder: label });
  input.setAttribute('aria-label', label);
  return input;
}

function show(card) {
  panel.replaceChildren(card);
  panel.hidden = false;
}

function close() {
  panel.hidden = true;
  panel.replaceChildren();
}
panel.addEventListener('click', (e) => { if (e.target === panel) close(); });

function card(title, text, ...rows) {
  const status = el('p', { className: 'fk-status' });
  const c = el('div', { className: 'fk-card' },
    el('div', { className: 'fk-mark', textContent: 'fOTR' }),
    el('h2', { textContent: title }),
    el('p', { className: 'fk-text', textContent: text }),
    ...rows, status,
    el('button', { className: 'fk-link', textContent: 'Close', onclick: close }));
  c.status = (msg, bad) => { status.textContent = msg; status.classList.toggle('fk-bad', !!bad); };
  return c;
}

function openSignIn() {
  const file = el('input', { type: 'file', accept: 'audio/wav,audio/x-wav,.wav', className: 'fk-file' });
  const pass = field('Passphrase', 'password', 'current-password');
  const go = el('button', { className: 'fk-gold', textContent: 'Sign in' });
  const c = card('Sign in with your sound key', 'Pick your Frosted sound key (.wav) and type its passphrase.',
    file, pass, go);
  go.onclick = async () => {
    if (!file.files[0]) return c.status('Pick your sound key file first.', true);
    if (!pass.value) return c.status('Type the passphrase.', true);
    go.disabled = true;
    c.status('Opening your sound key…');
    try {
      const key = await openSoundKey(await file.files[0].arrayBuffer(), pass.value);
      if (!key.jid) {
        throw new Error('This sound key only has your Frosted SMS key so far. Sign in with your chat account, ' +
          'then use Save sound key and pick this file to add your account to it.');
      }
      localStorage.setItem('fotr_id:' + bare(key.jid), key.id);
      if (api.connection.connected()) await api.user.logout();
      c.status('Signing in as ' + key.jid + '…');
      await api.user.login(key.jid, key.password);
      pass.value = '';
      close();
    } catch (e) {
      c.status(e.message || String(e), true);
      go.disabled = false;
    }
  };
  show(c);
}

function openSave() {
  const jid = bare(api.user.jid());
  const pw = field('Your account password', 'password', 'current-password');
  const p1 = field('New passphrase (8+ characters)', 'password', 'new-password');
  const p2 = field('Passphrase again', 'password', 'new-password');
  const existingLabel = el('div', { className: 'fk-note', textContent:
    'Optional: pick your Frosted SMS sound key to put both in one file. Then use that file\u2019s passphrase above.' });
  const existingFile = el('input', { type: 'file', accept: 'audio/wav,audio/x-wav,.wav', className: 'fk-file' });
  const go = el('button', { className: 'fk-gold', textContent: 'Make sound key' });
  const c = card('Save your fOTR sound key',
    'This seals ' + jid + ' and your fOTR identity into a sound file, locked with your passphrase. ' +
    'The same file also works in Frosted SMS. ' +
    'Keep it somewhere safe: anyone with the file and passphrase can sign in as you.',
    pw, p1, p2, existingLabel, existingFile, go);
  go.onclick = async () => {
    const live = api.connection.get();
    if (!pw.value) return c.status('Type your account password.', true);
    if (live && typeof live.pass === 'string' && live.pass && live.pass !== pw.value) {
      return c.status('That isn\u2019t the password you signed in with.', true);
    }
    if (p1.value.length < 8) return c.status('Use a passphrase of at least 8 characters.', true);
    if (p1.value !== p2.value) return c.status('The two passphrases don\u2019t match.', true);
    go.disabled = true;
    c.status('Making your sound key…');
    try {
      let existing = null;
      if (existingFile.files[0]) {
        try {
          existing = await openSoundKey(await existingFile.files[0].arrayBuffer(), p1.value);
        } catch (e) {
          throw new Error('Couldn\u2019t open that sound key with this passphrase. Use the passphrase it was made with.');
        }
      }
      const { wav, id } = await makeSoundKey({ jid, password: pw.value, passphrase: p1.value, existing });
      const name = 'Frosted-key-' + jid.split('@')[0].replace(/[^a-z0-9._-]/gi, '') + '.wav';
      if (!bridge) throw new Error('Saving files works in the Frosted app.');
      bridge.saveFile(name, wavToBase64(wav), 'audio/wav');
      localStorage.setItem('fotr_id:' + jid, id);
      tellApp();
      pw.value = p1.value = p2.value = '';
      c.status('Choose where to save it. Your fOTR ID is ' + id + '.');
    } catch (e) {
      c.status(e.message || String(e), true);
      go.disabled = false;
    }
  };
  show(c);
}

let sine4Card = null;

function openSine4() {
  const file = el('input', { type: 'file', accept: 'audio/wav,audio/x-wav,.wav,audio/*', className: 'fk-file' });
  const phrase = el('textarea', { className: 'fk-input fk-phrase', rows: 3, placeholder: '25-word phrase',
    autocomplete: 'off', autocapitalize: 'none', spellcheck: false });
  const go = el('button', { className: 'fk-gold', textContent: 'Use this key sound' });
  const c = card('Your Qoin.me key sound',
    'Pick your 4-second Qoin.me key sound and type its 25-word phrase. Frosted makes your fOTR ID from it, ' +
    'the same one Frosted SMS shows, and your wallet\u2019s key never leaves the sound.', file, phrase, go);
  go.onclick = async () => {
    if (!file.files[0]) return c.status('Pick your key sound first.', true);
    if (!phrase.value.trim()) return c.status('Type the 25-word phrase.', true);
    if (!bridge || !bridge.openSine4) return c.status('This works in the Frosted app.', true);
    go.disabled = true;
    c.status('Unlocking your key sound\u2026');
    sine4Card = { c, go, phrase };
    bridge.openSine4(wavToBase64(await file.files[0].arrayBuffer()), phrase.value);
  };
  show(c);
}

async function sine4Result(ok, value) {
  const s = sine4Card;
  sine4Card = null;
  if (!s) return;
  s.phrase.value = '';
  if (!ok) { s.go.disabled = false; return s.c.status(value, true); }
  const pub = Uint8Array.from(value.match(/../g), (h) => parseInt(h, 16));
  const id = await keyIdCode(Uint8Array.of(5, ...pub));
  const jid = bare(api.user.jid());
  localStorage.setItem('fotr_id:' + jid, id);
  tellApp();
  s.c.status('Your fOTR ID is now ' + id + ', made from your Qoin.me key sound.');
}

function openMenu() {
  const signedIn = api && api.connection.connected();
  const rows = [el('button', { className: 'fk-gold', textContent: 'Sign in with sound key', onclick: openSignIn })];
  if (signedIn) rows.push(el('button', { className: 'fk-outline', textContent: 'Save my sound key', onclick: openSave }));
  if (signedIn) rows.push(el('button', { className: 'fk-outline', textContent: 'Use my Qoin.me key sound', onclick: openSine4 }));
  const id = signedIn ? idFor(api.user.jid()) : '';
  show(card('fOTR sound keys',
    id ? 'Your fOTR ID is ' + id + '. Compare it with a friend\u2019s to check you have the right person.'
       : 'Your account and fOTR identity, saved as a sound file you can sign in with.', ...rows));
}

window.frostedKeys = { open: openMenu, sine4Result };
