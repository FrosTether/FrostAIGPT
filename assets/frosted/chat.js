import { homeScreen } from './home.js';
import { discover, serverOf } from './signin.js';
import { direct } from './direct.js';
import { roomsPanel } from './rooms.js';
import { socialsPanel } from './socials.js';
import converse from './converse/converse.min.js';
import { makeSoundKey, openSoundKey, wavToBase64 } from './fotr.js';
import { wavSamples } from './demodulate.js';
import { toOpus } from './opus.js';
import { directory, phonePanel } from './phone.js';
const bridge = window.FrostedBackup;
let api = null, converseApp = null, phoneReady = false;
const bare = jid => String(jid || '').split('/')[0].toLowerCase();
const idFor = jid => localStorage.getItem('fotr_id:' + bare(jid)) || '';
const tellApp = () => {};
const status = document.getElementById('status');
const panel = document.createElement('div');
panel.className = 'fk-backdrop';
panel.hidden = true;
document.body.appendChild(panel);
const wavSignIn = el('button', { className: 'fk-outline fz-wav', textContent: 'Sign in with my sound key', onclick: openSignIn });
document.body.append(el('div', { className: 'fz-word fz-signword', textContent: 'Frozen' }), wavSignIn);
// Rooms are not end-to-end encrypted, so their cards don't carry the fOTR mark.
const plainCard = (...args) => { const c = card(...args); c.querySelector('.fk-mark').remove(); return c; };
const ui = { el, field, card: plainCard, show, close };
const rooms = roomsPanel({ ui, getApi: () => api, copy: copyText });
const socials = socialsPanel({ ui, getApi: () => api, getEnv: () => client.env });
const gateway = new URLSearchParams(location.search).get('gateway');
const home = homeScreen({
  ui: { ...ui, isOpen: () => !panel.hidden }, getClient: () => converseApp, rooms, socials, copy: copyText, startInChat: !!gateway,
  phone: { ready: () => phoneReady, open: () => numbers.open() },
  backup: { open: openMenu }
});
// The app's Back button asks here first.
window.frostedBack = () => home.back();
const client = window.converse || converse;
client.plugins.add('frosted-backup', {initialize() {
  converseApp = this._converse;
  api = converseApp.api;
  if (!gateway) window.frozenDirect = direct(api, bridge, attrs => client.env.$msg(attrs));
  api.listen.on('connected', async () => {
    document.body.classList.remove('fz-signin');
    await Promise.all([api.waitUntil('rosterContactsFetched'), api.waitUntil('chatBoxesFetched')]);
    home.start();
  });
  api.listen.on('logout', () => { home.stop(); document.body.classList.add('fz-signin'); });
}});
client.plugins.add('frosted-rooms', {
  initialize() {
    const api = this._converse.api;
    api.listen.on('connected', () => {
      if (!this.keepsSocials) socials.keepOnProfileSave(api);
      this.keepsSocials = true;
    });
    api.listen.on('getHeadingButtons', (view, buttons) => {
      const chat = view.model;
      const room = chat.get('type') === 'chatroom';
      if (!room && chat.get('type') !== 'chatbox') return buttons;
      const button = (name, text, icon_class, run) => ({
        name, i18n_text: text, i18n_title: text, icon_class, a_class: 'frosted-' + name, standalone: false,
        handler: ev => { ev.preventDefault(); run(); }
      });
      if (room) buttons.push(button('room-code', 'Room code and PIN', 'fa-lock', () => rooms.details(chat)));
      buttons.push(button('socials', 'Socials', 'fa-users', () => socials.openFor('Socials', room
        ? chat.occupants.filter(o => o.get('presence') === 'online' && o.get('nick') !== chat.get('nick'))
          .map(o => ({ name: o.getDisplayName(), jid: o.get('jid') || o.get('from') }))
        : [{ name: chat.getDisplayName(), jid: chat.get('jid') }])));
      return buttons;
    });
  }
});
if (gateway) {
  client.plugins.add('frozen-gateway', {
    initialize() {
      const api = this._converse.api;
      api.listen.on('rosterInitialized', async () => {
        if (!/^[a-zA-Z0-9._+=-]{1,128}@[a-zA-Z0-9.-]{1,190}$/.test(gateway)) return;
        try { await api.chats.open(gateway); }
        catch { status.hidden=false; status.textContent = 'Open your gateway contact from the roster.'; }
      });
    }
  });
}
try {
  await client.initialize({
    assets_path:'./converse/', view_mode:'fullscreen', theme:'frosted', dark_theme:'frosted',
    i18n:'en', omemo_default:true, allow_registration:false, discover_connection_methods:true,
    show_client_info:false, allow_url_history_change:false,
    allow_non_roster_messaging:true, persistent_store:'IndexedDB', play_sounds:false, popular_emojis:[':thumbsup:',':heart:',':joy:',':fire:',':skull:'],
    auto_reconnect:true, loglevel:'warn', whitelisted_plugins:gateway ? ['frozen-gateway','frosted-backup','frosted-rooms'] : ['frosted-backup','frosted-rooms']
  });
  status.hidden=true;
  if (!api.connection.connected()) document.body.classList.add('fz-signin');
} catch {
  status.textContent = 'Unable to start XMPP. Check your Android System WebView version.';
}

// ---- fOTR sound key panel ----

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

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* Older WebViews need the fallback. */ }
  const box = el('textarea', { value: text });
  panel.append(box);
  box.select();
  const copied = document.execCommand('copy');
  box.remove();
  return copied;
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

function accountLogin() {
  if(api?.connection.connected()){close();return;}
  const addr=field('XMPP address','text','username');
  addr.autocapitalize='none';
  const password=field('XMPP password','password','current-password');
  const submit=el('button',{className:'fk-gold',textContent:'Sign in'});
  const providers=el('a',{href:'https://jabber.hot-chilli.net/forms/create/',className:'fk-outline',textContent:'Create an account with Hot-Chilli ↗'});
  const c=plainCard('Chat sign-in','Use an XMPP account, separate from your Frost.me key. Use your own provider or register in your browser, then return here.',
    addr,password,submit,providers,el('button',{className:'fk-link',textContent:'Restore account from Opus file',onclick:openSignIn}));
  submit.onclick=async()=>{
    if(!password.value)return c.status('Enter the password for your XMPP account.',true);
    const jid=addr.value.trim();
    submit.disabled=true;addr.disabled=true;password.disabled=true;
    c.status('Looking up your chat server…');
    try{
      await signIntoChat(jid,password.value,c);
      password.value='';
    }catch(error){
      submit.disabled=false;addr.disabled=false;password.disabled=false;
      c.status(error.message,true);
    }
  };
  c.style.padding='12px';c.style.gap='5px';
  c.insertBefore(c.lastElementChild,c.firstElementChild);
  show(c);
}
async function signIntoChat(jid,password,c){
  if(!api||!password)throw Error('Enter the XMPP account credentials.');
  const endpoints=await discover(jid);
  if(!panel.contains(c))return;
  if(api.connection.connected())throw Error('An account is already connected. Sign out before switching accounts.');
  api.settings.set('discover_connection_methods',false);
  api.settings.set('websocket_url',endpoints.websocket_url);
  api.settings.set('bosh_service_url',endpoints.bosh_service_url);
  c.status('Connecting to '+serverOf(jid)+'…');
  let timer;
  try{
    await Promise.race([
      Promise.resolve().then(()=>api.user.login(jid,password)).then(()=>new Promise((resolve,reject)=>{
        const end=Date.now()+18000;
        function check(){
          if(api.connection.connected()&&api.connection.get()?.authenticated&&bare(api.user.jid())===bare(jid))return resolve();
          if(!panel.contains(c)||Date.now()>=end)return reject();
          setTimeout(check,250);
        }
        check();
      })),
      new Promise((_,reject)=>{timer=setTimeout(reject,20000);})
    ]);
    if(panel.contains(c))close();
  }catch{
    try{api.connection.get()?.disconnect();}catch{}
    throw Error('Sign-in did not complete. Check your XMPP password and network. Use Account → Reload sign-in to reset the connection.');
  }finally{
    clearTimeout(timer);
    api.settings.set('discover_connection_methods',true);
    api.settings.set('websocket_url','');
    api.settings.set('bosh_service_url','');
  }
}

function openSignIn() {
  const file = el('input', { type: 'file', accept: 'audio/*,.opus,.ogg,.wav', className: 'fk-file' });
  const pass = field('Passphrase', 'password', 'current-password');
  const go = el('button', { className: 'fk-gold', textContent: 'Sign in' });
  const c = card('Sign in with your sound key', 'Pick your sound key (.opus or .wav) and type its passphrase.',
    file, pass, go);
  go.onclick = async () => {
    if (!file.files[0]) return c.status('Pick your sound key file first.', true);
    if (file.files[0].size > 4 * 1024 * 1024) return c.status('Backup is too large.', true);
    if (!pass.value) return c.status('Type the passphrase.', true);
    go.disabled = true;
    c.status('Opening your sound key…');
    try {
      const key = await openSoundKey(await file.files[0].arrayBuffer(), pass.value);
      if (!api) throw new Error('Chat is still loading.');
      if (!key.jid) {
        throw new Error('This sound key only has your Phone key so far. Sign in with your chat account, ' +
          'then use Save sound key and pick this file to add your account to it.');
      }
      localStorage.setItem('fotr_id:' + bare(key.jid), key.id);
      if (api.connection.connected()) throw Error("Sign out of your current chat account first.");
      c.status('Signing in as ' + key.jid + '…');
      await signIntoChat(key.jid, key.password,c);
      pass.value = '';
    } catch (e) {
      c.status(e.message || String(e), true);
      go.disabled = false;
    }
  };
  show(c);
}

/** The backup as .opus once it has been read back from it, or the WAV when this phone can't write Opus. */
async function asOpus(wav, passphrase, id) {
  try {
    const opus = await toOpus(wavSamples(wav));
    if (opus && (await openSoundKey(opus.buffer, passphrase)).id === id) return opus.buffer;
  } catch (e) { console.warn('Keeping the WAV backup:', e.message); }
  return wav;
}

function openSave() {
  if (!api || !api.connection.connected()) return;
  const jid = bare(api.user.jid());
  const pw = field('Your account password', 'password', 'current-password');
  const p1 = field('New passphrase (15+ characters)', 'password', 'new-password');
  const p2 = field('Passphrase again', 'password', 'new-password');
  const existingLabel = el('div', { className: 'fk-note', textContent:
    'Optional: pick your Phone sound key to put both in one file. Enter the old backup password below if it differs.' });
  const oldPass = field('Old backup password (if different)', 'password', 'current-password');
  const existingFile = el('input', { type: 'file', accept: 'audio/*,.opus,.ogg,.wav', className: 'fk-file' });
  const go = el('button', { className: 'fk-gold', textContent: 'Make sound key' });
  const c = card('Save your fOTR sound key',
    'This seals ' + jid + ' and your fOTR identity into a sound file, locked with your passphrase. ' +
    'A compatible Phone backup can be included in the same file. ' +
    'Keep it somewhere safe: anyone with the file and passphrase can sign in as you.',
    pw, p1, p2, existingLabel, existingFile, oldPass, go);
  go.onclick = async () => {
    const live = api.connection.get();
    if (!pw.value) return c.status('Type your account password.', true);
    if (live && typeof live.pass === 'string' && live.pass && live.pass !== pw.value) {
      return c.status('That isn\u2019t the password you signed in with.', true);
    }
    if (Array.from(p1.value).length < 15) return c.status('Use a passphrase of at least 15 characters.', true);
    if (p1.value !== p2.value) return c.status('The two passphrases don\u2019t match.', true);
    go.disabled = true;
    c.status('Making your sound key…');
    try {
      let existing = null;
      if (existingFile.files[0]) {
        if (existingFile.files[0].size > 4 * 1024 * 1024) throw new Error('Backup is too large.');
        try {
          existing = await openSoundKey(await existingFile.files[0].arrayBuffer(), oldPass.value || p1.value);
        } catch (e) {
          throw new Error('Couldn\u2019t open that sound key with this passphrase. Use the old backup password it was made with.');
        }
      }
      const { wav, id } = await makeSoundKey({ jid, password: pw.value, passphrase: p1.value, existing });
      if (!bridge) throw new Error('Saving files works in Frozen Messenger.');
      if (wav.byteLength > 4 * 1024 * 1024) throw new Error('Combined backup exceeds the supported size. Keep your existing backup.');
      bridge.saveBackup(wavToBase64(await asOpus(wav, p1.value, id)));
      localStorage.setItem('fotr_id:' + jid, id);
      tellApp();
      pw.value = p1.value = p2.value = oldPass.value = '';
      c.status('Choose where to save it. Chat backup fingerprint: ' + id + '.');
    } catch (e) {
      c.status(e.message || String(e), true);
      go.disabled = false;
    }
  };
  show(c);
}


function openMenu() {
  const signedIn = api && api.connection.connected();
  const rows = [el('button', {className:'fk-gold',textContent:'Restore Chat account from Opus file',onclick:openSignIn})];
  if (signedIn) rows.push(el('button',{className:'fk-outline',textContent:'Save encrypted Chat backup',onclick:openSave}));
  show(card('fOTR backups', 'Backup files are private credentials, not chat messages. Phone identity is managed in the native tab. Chat backup fingerprints do not verify peers; check OMEMO devices separately.', ...rows));
}
const numbers=phonePanel({
  ui:{el,field,card,show,close}, bridge,
  account:()=>api && api.connection.connected() ? bare(api.user.jid()) : '',
  openChat:jid=>api.chats.open(jid)
});
if (!gateway && api && !api.connection.connected()) accountLogin();
// Number sign-up stays out of sight until the directory says it is switched on.
if (bridge) phoneReady = await directory.ready();
