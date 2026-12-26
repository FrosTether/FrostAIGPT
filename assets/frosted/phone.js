// Phone number registration and lookup, against the Frosted phone directory (server/phone-directory).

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
  old_app: 'They registered with an older version of the app. Ask them to update it and register again.',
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

// The page can't reach the network. The app's native side signs each request with this phone's key and sends it.
const open = new Map();
let last = 0;
globalThis.answered = (id, status, text) => { open.get(id)?.({ status, text }); open.delete(id); };

async function call(method, path, body, token = '') {
  const id = ++last;
  const { status, text } = await new Promise((resolve) => {
    open.set(id, resolve);
    window.FrozenRooms.directory(id, method, path, body ? JSON.stringify(body) : '', token);
  });
  if (status === 204) return {};
  let data;
  try { data = JSON.parse(text); } catch { throw new DirectoryError('unreachable'); }
  if (!status || !data || typeof data !== 'object') throw new DirectoryError('unreachable');
  if (status >= 300) throw new DirectoryError(data.error, data);
  if ((path === '/v1/start' && (typeof data.session !== 'string' || !data.session || !Number.isFinite(data.resendAfter))) ||
      (path === '/v1/verify' && (typeof data.token !== 'string' || !data.token))) {
    throw new DirectoryError('unreachable');
  }
  return data;
}

// The directory keeps addresses in the form name@place. For rooms that is the phone's Qore address.
const PLACE = '@qore';

export const directory = {
  /** Whether sign-up is switched on. Any trouble reaching the directory counts as off. */
  ready: async () => { try { return (await call('GET', '/v1/status')).ready === true; } catch { return false; } },
  start: (number, address) => call('POST', '/v1/start', { number, address: address + PLACE }),
  verify: (session, number, code) => call('POST', '/v1/verify', { session, number, code }),
  /** Gives { address, device }. device changes when the number moves to another phone. */
  lookup: async (number, token) => {
    const found = await call('POST', '/v1/lookup', { number }, token);
    const address = String(found.address || '');
    if (!/^[0-9a-f]{64}@qore$/.test(address)) throw new DirectoryError('old_app');
    return { address: address.slice(0, 64), device: String(found.device || '') };
  },
  remove: (token) => call('DELETE', '/v1/registration', null, token),
};
