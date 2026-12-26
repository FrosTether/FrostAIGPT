// Phone number registration and lookup, against the Frosted phone directory (server/phone-directory).
export const DIRECTORY = 'https://frosted-directory.finux.tech';

const MESSAGES = {
  not_ready: 'Phone registration isn\u2019t switched on yet.',
  unreachable: 'Couldn\u2019t reach the phone directory. Check your connection and try again.',
  bad_number: 'That doesn\u2019t look like a full phone number. Outside the US and Canada, start with + and the country code.',
  country_not_supported: 'Phone registration isn\u2019t available in that country yet.',
  bad_address: 'This chat address can\u2019t be registered.',
  text_not_sent: 'The text couldn\u2019t be sent. Try again in a minute.',
  check_failed: 'Couldn\u2019t check the code just now. Try again.',
  code_expired: 'That code has expired or was tried too many times. Ask for a new one.',
  not_registered: 'This number is no longer registered here. It may have been registered on another phone. Register again.',
  wrong_phone: 'This phone couldn\u2019t prove that the registration belongs to it. Register your number again.',
  wrong_clock: 'Your phone\u2019s date or time looks wrong. Set it to automatic and try again.',
  no_device_key: 'This phone couldn\u2019t make its secure key, so it can\u2019t register a number.',
  not_found: 'Nobody has registered that number yet.',
};

export class DirectoryError extends Error {
  constructor(code, body = {}) {
    let text = MESSAGES[code] || 'Something went wrong with the phone directory. Try again later.';
    if (code === 'wrong_code') {
      text = body.attemptsLeft > 0
        ? 'That code isn\u2019t right. Tries left: ' + body.attemptsLeft + '.'
        : 'That code isn\u2019t right. Ask for a new one.';
    }
    if (code === 'too_many') text = 'Too many tries. Wait ' + wait(body.retryAfter) + ' and try again.';
    super(text);
    this.code = code;
  }
}

function wait(seconds) {
  if (!(seconds > 0)) return 'a while';
  const [n, unit] = seconds <= 90 ? [seconds, 'second'] : seconds <= 5400 ? [Math.ceil(seconds / 60), 'minute'] : [Math.ceil(seconds / 3600), 'hour'];
  return n + ' ' + unit + (n === 1 ? '' : 's');
}

/** Turns what a person typed into +countrycode form, or '' if it can't be one. Bare numbers are read as US/Canada. */
export function normalizeNumber(typed) {
  const text = String(typed || '').trim();
  if (!/^\+?[\d\s().\-\u2010-\u2015\u00a0]+$/.test(text)) return '';
  let digits = text.replace(/\D/g, '');
  if (!text.startsWith('+')) {
    if (digits.length === 10) digits = '1' + digits;
    else if (digits.length !== 11 || digits[0] !== '1') return '';
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? '+' + digits : '';
}

// The app's native side holds this phone's key and signs each request with it.
async function call(method, path, body, token) {
  const phone = window.FrostedBackup;
  const text = body ? JSON.stringify(body) : '';
  const time = String(Date.now());
  const signature = phone && phone.signRequest ? phone.signRequest([method, path, time, text].join('\n')) : '';
  if (!signature) throw new DirectoryError('no_device_key');
  let res, data = {};
  try {
    res = await fetch(DIRECTORY + path, {
      method,
      headers: { 'x-frosted-time': time, 'x-frosted-signature': signature,
        ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: 'Bearer ' + token }) },
      body: text || undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch { throw new DirectoryError('unreachable'); }
  if (res.status !== 204) {
    try { data = await res.json(); } catch { throw new DirectoryError('unreachable'); }
    if (!data || typeof data !== 'object') throw new DirectoryError('unreachable');
  }
  if (!res.ok) throw new DirectoryError(data.error, data);
  if ((path === '/v1/start' && (typeof data.session !== 'string' || !data.session || !Number.isFinite(data.resendAfter))) ||
      (path === '/v1/verify' && (typeof data.token !== 'string' || !data.token))) {
    throw new DirectoryError('unreachable');
  }
  return data;
}

export const directory = {
  /** Whether sign-up is switched on. Any trouble reaching the directory counts as off. */
  ready: async () => {
    try {
      const res = await fetch(DIRECTORY + '/v1/status', { signal: AbortSignal.timeout(20000) });
      return res.ok && (await res.json()).ready === true;
    } catch { return false; }
  },
  start: async (number, address) => {
    // Asking for the key also makes it the first time, so it has to come before signing.
    const device = window.FrostedBackup && window.FrostedBackup.deviceKey ? window.FrostedBackup.deviceKey() : '';
    if (!device) throw new DirectoryError('no_device_key');
    return call('POST', '/v1/start', { number, address, device });
  },
  verify: (session, number, code) => call('POST', '/v1/verify', { session, number, code }),
  lookup: (number, token) => call('POST', '/v1/lookup', { number }, token),
  remove: (token) => call('DELETE', '/v1/registration', null, token),
};

/** ui: the card helpers from chat.js. account() gives the signed-in address or ''. */
export function phonePanel({ ui, account, openChat, bridge }) {
  const { el, field, card, show, close } = ui;
  const slot = (address) => 'frosted_phone:' + address;
  const read = (key) => {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  };
  const saved = (address) => read(slot(address));
  const foundSlot = (address) => 'frosted_found:' + address;
  const gold = (textContent, onclick) => el('button', { className: 'fk-gold', textContent, onclick });
  const outline = (textContent, onclick) => el('button', { className: 'fk-outline', textContent, onclick });
  const phoneField = (label) => Object.assign(field(label, 'tel', 'tel'), { inputMode: 'tel' });
  let picked = null;

  // Runs one request with the button off, and shows what went wrong on the card.
  async function run(c, button, working, task) {
    button.disabled = true;
    c.status(working);
    try { await task(); } catch (e) { c.status(e.message, true); } finally { button.disabled = false; }
  }

  function askNumber(address, typed = '', problem = '') {
    const number = phoneField('Your phone number');
    number.value = typed;
    const go = gold('Text me a code');
    const c = card('Register your phone number',
      'We\u2019ll text you a six-digit code. Your number then belongs to this phone only. After that, registered people who have your number can find ' + address +
      '. Your carrier may charge for the text.', outline('Skip for now', close), number, go);
    go.onclick = () => {
      const full = normalizeNumber(number.value);
      if (!full) return c.status(MESSAGES.bad_number, true);
      return run(c, go, 'Sending a code\u2026', async () => {
        const started = await directory.start(full, address);
        if (c.isConnected && account() === address) askCode(address, full, started);
      });
    };
    show(c);
    if (problem) c.status(problem, true);
  }

  function askCode(address, number, started) {
    let session = started.session;
    const code = Object.assign(field('Six-digit code', 'text', 'one-time-code'), { inputMode: 'numeric', maxLength: 7 });
    const go = gold('Confirm');
    const again = outline('Send a new code');
    const c = card('Enter your code', 'We texted a code to ' + number + '. It works for ten minutes.',
      outline('Skip for now', close), code, go, again, outline('Change number', () => askNumber(address, number)));
    const coolDown = (seconds) => {
      again.disabled = true;
      let left = seconds;
      const tick = () => {
        if (!c.isConnected) return;
        if (left <= 0) { again.disabled = false; again.textContent = 'Send a new code'; return; }
        again.textContent = 'Send a new code in ' + left-- + 's';
        setTimeout(tick, 1000);
      };
      tick();
    };
    go.onclick = () => {
      const digits = code.value.replace(/\s/g, '');
      if (!/^\d{6}$/.test(digits)) return c.status('Type the six digits from the text.', true);
      return run(c, go, 'Checking\u2026', async () => {
        const { token } = await directory.verify(session, number, digits);
        localStorage.setItem(slot(address), JSON.stringify({ number, token }));
        if (c.isConnected && account() === address) find(address, 'Your number is registered.');
      });
    };
    again.onclick = async () => {
      again.disabled = true;
      c.status('Sending a new code\u2026');
      try {
        const next = await directory.start(number, address);
        session = next.session;
        code.value = '';
        c.status('New code sent. The earlier one no longer works here.');
        coolDown(next.resendAfter);
      } catch (e) { c.status(e.message, true); again.disabled = false; }
    };
    show(c);
    coolDown(started.resendAfter);
    code.focus();
  }

  function find(address, message = '') {
    const mine = saved(address);
    const number = phoneField('Their phone number');
    const go = gold('Find and chat');
    const rows = [number, go];
    if (bridge && bridge.pickContact) rows.push(outline('Pick from my contacts', () => bridge.pickContact()));
    const drop = outline('Remove my number');
    rows.push(drop);
    const c = card('Find someone by phone number',
      'You are registered as ' + mine.number + '. We check one number at a time and never upload your contacts. ' +
      'Finding someone doesn\u2019t prove who they are, so check their OMEMO devices before sharing anything private.', ...rows);
    // The server forgets a phone when its number is registered somewhere else.
    const orSignedOut = (task) => async () => {
      try { await task(); } catch (e) {
        if (e.code !== 'not_registered' && e.code !== 'wrong_phone' && e.code !== 'no_device_key') throw e;
        localStorage.removeItem(slot(address));
        askNumber(address, mine.number, e.message);
      }
    };
    go.onclick = () => {
      const full = normalizeNumber(number.value);
      if (!full) return c.status(MESSAGES.bad_number, true);
      return run(c, go, 'Looking\u2026', orSignedOut(async () => {
        const found = await directory.lookup(full, mine.token);
        const known = read(foundSlot(address)) || {};
        const before = known[full];
        const chat = async () => {
          localStorage.setItem(foundSlot(address), JSON.stringify({ ...known, [full]: { address: found.address, device: found.device } }));
          await openChat(found.address);
          close();
        };
        if (before && (before.device !== found.device || before.address !== found.address)) moved(address, full, before, found, chat);
        else await chat();
      }));
    };
    drop.onclick = () => run(c, drop, 'Removing\u2026', orSignedOut(async () => {
      await directory.remove(mine.token);
      localStorage.removeItem(slot(address));
      askNumber(address);
    }));
    picked = (value) => { if (c.isConnected) { number.value = value; c.status(''); } };
    show(c);
    if (message) c.status(message);
  }

  function moved(address, number, before, found, chat) {
    const account = before.address === found.address ? '' : ' The chat account changed too, from ' + before.address + ' to ' + found.address + '.';
    const go = gold('Chat anyway');
    const c = card('This number moved to a different phone',
      number + ' was registered on another phone since you last found it.' + account +
      ' They may have a new phone, or someone else may have their number. Ask them another way before sharing anything private.',
      go, outline('Go back', () => find(address)));
    go.onclick = () => run(c, go, 'Opening\u2026', chat);
    show(c);
  }

  return {
    open() {
      const address = account();
      if (!address) return show(card('Phone number', 'Phone lookup is optional. First sign in with your XMPP address and password, or use Chat backup to restore your account. Return here to link your number.', outline('Return to sign-in', close)));
      return saved(address) ? find(address) : askNumber(address);
    },
    picked(value) { if (picked) picked(String(value || '')); },
  };
}
