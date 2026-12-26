// Rooms, people, Spots and socials. The app's native side holds the keys, talks to the Qore relay and keeps the
// messages; this only draws them and passes on what the person taps. Names, messages, pictures and links come from
// other people, so they are only ever set as text or go through the checks in links.js.
import { PLATFORMS, MAX_LINKS, MAX_SPOT, socialUrl, spotItem, title, readProfile } from './links.js';
import { directory, normalizeNumber } from './phone.js';

const native = window.FrozenRooms;
const PIN = /^[0-9]{4,12}$/;
const REACTIONS = ['❤️', '😂', '👍', '😮', '😢', '🔥'];
const ICONS = {
  lock: 'M7 10V7a5 5 0 0 1 10 0v3h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h1zm2 0h6V7a3 3 0 0 0-6 0v3z',
  door: 'M5 3h10a1 1 0 0 1 1 1v4h-2V5H7v14h7v-3h2v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm12.500 5.500L21 12l-3.500 3.500-1.400-1.400 1.100-1.100H10v-2h7.200l-1.100-1.100 1.400-1.400z',
  link: 'M10.600 13.400a1 1 0 0 0 1.400 0l4-4a3 3 0 1 0-4.200-4.200l-1.300 1.200L9 5l1.300-1.300a5 5 0 1 1 7.100 7.100l-4 4a3 3 0 0 1-4.200 0l1.400-1.400zm2.800-2.800a1 1 0 0 0-1.400 0l-4 4a3 3 0 1 0 4.200 4.200l1.300-1.200L15 19l-1.300 1.300a5 5 0 1 1-7.100-7.100l4-4a3 3 0 0 1 4.200 0l-1.400 1.400z',
  spot: 'M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm12 0h1.800v2.600h2.700v1.800h-2.700V20H16v-2.600h-2.700v-1.800H16V13z',
  star: 'M12 3l2.700 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8L12 3z',
  back: 'M15.500 4.500 8 12l7.500 7.500-1.800 1.800L4.400 12l9.300-9.300z',
  picture: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 2v9.500l3.800-3.800 4 4 2.700-2.700L19 16.500V6H5zm10 1.500a1.700 1.700 0 1 1 0 3.400 1.700 1.700 0 0 1 0-3.400z',
  send: 'M3 4l18 8-18 8 2.500-7L14 12l-8.500-1L3 4z'
};

// ---- small helpers ----
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(k => k != null && k !== false));
  return node;
}
function icon(name) {
  const make = tag => document.createElementNS('http://www.w3.org/2000/svg', tag), svg = make('svg'), path = make('path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
function button(className, label, onclick, ...kids) {
  const b = el('button', { className, type: 'button', onclick }, ...kids);
  if (label) b.setAttribute('aria-label', label);
  return b;
}
function field(label, props = {}) {
  const input = el('input', { className: 'field', type: 'text', placeholder: label, autocomplete: 'off', ...props });
  input.setAttribute('aria-label', label);
  return input;
}
const pinField = label => field(label, { type: 'password', inputMode: 'numeric', maxLength: 12 });
const act = what => native.act(JSON.stringify(what));
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function shortTime(seconds, now = new Date()) {
  if (!seconds) return '';
  const time = new Date(seconds * 1000);
  if (time.toDateString() === now.toDateString()) return time.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (now - time < 6 * 864e5) return time.toLocaleDateString([], { weekday: 'short' });
  return time.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function dayName(seconds) {
  const time = new Date(seconds * 1000), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : time.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}
function face(name, photo, big) {
  return el('span', { className: 'face' + (big ? ' big' : '') }, photo ? el('img', { src: photo, alt: '' }) : (Array.from(name.trim())[0] || '?').toUpperCase());
}
/** Shrinks a picture until it fits. A message can carry about 180 KB of picture. */
async function shrink(file, side, most, square) {
  const image = await createImageBitmap(file), canvas = document.createElement('canvas');
  for (let size = side, quality = .82; size > 40; size *= .75, quality = Math.max(.5, quality - .08)) {
    const crop = square ? Math.min(image.width, image.height) : 0;
    const w = crop || image.width, h = crop || image.height, scale = Math.min(1, size / Math.max(w, h));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d').drawImage(image, (image.width - w) / 2, (image.height - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    if (url.length <= most) return url;
  }
  throw new Error('That picture can’t be used.');
}
function pickPicture(side, most, square, done, failed) {
  const input = el('input', { type: 'file', accept: 'image/*' });
  input.onchange = async () => {
    if (!input.files[0]) return;
    try { done(await shrink(input.files[0], side, most, square)); } catch { failed('That picture can’t be used.'); }
  };
  input.click();
}

// ---- state ----
let book, here = '';
const refresh = () => { book = JSON.parse(native.snapshot()); };
const rooms = () => Object.values(book.rooms).sort((a, b) => (b.last?.at || 0) - (a.last?.at || 0) || a.name.localeCompare(b.name));
const mine = () => ({ name: '', photo: '', links: [], spots: [], ...book.profile });
const profileIn = (room, id) => (id === book.self ? readProfile(book.profile) : readProfile(room?.members.find(m => m.id === id)?.profile));
function stars() { try { return new Set(JSON.parse(localStorage.getItem('stars'))); } catch { return new Set(); } }
function saveProfile(change) {
  act({ do: 'profile', profile: { ...mine(), ...change } });
  refresh();
  draw();
}
/** Everyone you share a room with: favourites first, then who spoke last. */
function people() {
  const found = new Map(), starred = stars();
  for (const room of rooms()) {
    for (const m of room.members) {
      if (m.id === book.self) continue;
      const p = found.get(m.id) || { id: m.id, ...readProfile(m.profile), rooms: [], heard: 0, starred: starred.has(m.id) };
      p.rooms.push(room.name);
      if (room.last?.from === m.id) p.heard = Math.max(p.heard, room.last.at);
      found.set(m.id, p);
    }
  }
  return [...found.values()].sort((a, b) => b.starred - a.starred || b.heard - a.heard || a.name.localeCompare(b.name));
}

// ---- sheets ----
let sheet = null;
function show(heading, text, ...kids) {
  close();
  const status = el('p', { className: 'status' });
  status.setAttribute('role', 'status');
  const card = el('div', { className: 'card' }, el('h2', { textContent: heading }), text && el('p', { className: 'text', textContent: text }), ...kids, status, button('plain', '', close, 'Close'));
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', heading);
  sheet = el('div', { className: 'shade', onclick: e => { if (e.target === sheet) close(); } }, card);
  document.body.append(sheet);
  return (message, bad) => { status.textContent = message; status.classList.toggle('bad', !!bad); };
}
function close() { sheet?.remove(); sheet = null; }
let toastTimer;
function toast(text) {
  document.querySelector('.toast')?.remove();
  const t = el('p', { className: 'toast', textContent: text });
  t.setAttribute('role', 'status');
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 4500);
}
const invite = room => 'Join my room “' + room.name + '” in Frozen Messenger. Open Rooms, tap Join room and use this code:\n' + room.code + '\nI’ll tell you the PIN separately.';

/** Rooms show who said what, so ask for a name before the first one. */
function named(next) {
  if (mine().name.trim()) return next();
  const name = field('Your name', { maxLength: 40 });
  const say = show('What should people call you?', 'Everyone in your rooms sees this name.', name, button('gold', '', () => {
    if (!name.value.trim()) return say('Type a name first.', true);
    saveProfile({ name: name.value.trim() });
    next();
  }, 'Next'));
  name.focus();
}
function openCreate() {
  const name = field('Room name', { maxLength: 60 }), pin = pinField('PIN, 4 to 12 digits'), again = pinField('PIN again');
  const say = show('New room', 'People need the room’s code and this PIN to get in.', name, pin, again, button('gold', '', e => {
    if (!name.value.trim()) return say('Give the room a name.', true);
    if (!PIN.test(pin.value)) return say('A PIN is 4 to 12 digits.', true);
    if (pin.value !== again.value) return say('The two PINs are different.', true);
    e.currentTarget.disabled = true;
    opening = true;
    act({ do: 'create', name: name.value, pin: pin.value });
    say('Making the room…');
  }, 'Make room'));
  name.focus();
}
function openJoin(code = '') {
  const box = field('Room code', { value: code, autocapitalize: 'characters', spellcheck: false }), pin = pinField('PIN');
  const say = show('Join a room', 'Ask whoever made the room for its code and PIN.', box, pin, button('gold', '', () => {
    // People paste the whole invitation, so look for the code in it.
    const found = box.value.toUpperCase().match(/(?:[2-9A-HJ-NP-Z]{4}-){6}[2-9A-HJ-NP-Z]{2}|\b[2-9A-HJ-NP-Z]{26}\b/)?.[0];
    if (!found) return say('That isn’t a room code. It looks like K7QF-…, 26 letters and digits.', true);
    if (!PIN.test(pin.value)) return say('A PIN is 4 to 12 digits.', true);
    act({ do: 'join', code: found, pin: pin.value });
    refresh();
    draw();
    close();
  }, 'Join'));
  (code ? pin : box).focus();
}

const anchor = link => el('a', { className: 'row', href: link.url, textContent: title(link) });
const thing = item => el('a', { className: 'row thing', href: item.url }, el('b', { textContent: item.title }), el('span', { textContent: new URL(item.url).hostname }));
const heading = text => el('h3', { textContent: text });
function openPerson(id) {
  const room = rooms().find(r => r.members.some(m => m.id === id)), p = profileIn(room, id);
  const shared = rooms().filter(r => r.members.some(m => m.id === id));
  show(p.name, '', face(p.name, p.photo, true),
    p.spots.length > 0 && heading('Spot'), ...p.spots.map(thing), p.links.length > 0 && heading('Socials'), ...p.links.map(anchor),
    p.spots.length + p.links.length > 0 && el('p', { className: 'text', textContent: 'They added these links themselves. Nobody checked them.' }),
    heading('Rooms you share'), ...shared.map(r => button('row', '', () => { close(); enter(r.room); }, r.name)));
}
/** A list on my own profile: what's there with Remove, and a way to add. */
function editList(say, key, most, shown, removed) {
  const list = el('div', { className: 'list' });
  const paint = () => list.replaceChildren(...mine()[key].map(item => el('div', { className: 'pair' }, shown(item),
    button('plain', 'Remove ' + (item.title || title(item)), () => { saveProfile({ [key]: mine()[key].filter(i => i.url !== item.url) }); paint(); say(removed); }, 'Remove'))));
  paint();
  const add = item => {
    if (mine()[key].some(i => i.url === item.url)) { say('You already added that one.', true); return false; }
    if (mine()[key].length >= most) { say('You can add up to ' + most + '.', true); return false; }
    saveProfile({ [key]: [...mine()[key], item] });
    paint();
    return true;
  };
  return { list, add };
}
function openSocials() {
  let say = () => {};
  const { list, add } = editList((...a) => say(...a), 'links', MAX_LINKS, anchor, 'Removed.');
  const select = el('select', { className: 'field' }, ...PLATFORMS.map(p => el('option', { value: p.label, textContent: p.label })));
  select.setAttribute('aria-label', 'Social account');
  const input = field('Username or link', { autocapitalize: 'none' });
  select.onchange = () => { input.placeholder = PLATFORMS.find(p => p.label === select.value).hint || 'Username or link'; input.setAttribute('aria-label', input.placeholder); };
  say = show('My socials', 'Everyone in your rooms can see these.', list, select, input, button('gold', '', () => {
    const url = socialUrl(select.value, input.value);
    if (!url) return say('That doesn’t look right for ' + select.value + '.', true);
    if (add({ label: select.value, url })) { input.value = ''; say('Added.'); }
  }, 'Add'));
}
function openSpots() {
  let say = () => {};
  const { list, add } = editList((...a) => say(...a), 'spots', MAX_SPOT, thing, 'Taken down.');
  const name = field('What is it? (My song, my page…)', { maxLength: 60 }), address = field('Link to it', { type: 'url', autocapitalize: 'none' });
  const theirs = people().filter(p => p.spots.length).map(p => el('div', { className: 'list' }, heading(p.name), ...p.spots.map(thing)));
  say = show('Spots', 'Put up your own stuff: a video, a song, a game or your page. Everyone in your rooms can see it.',
    heading('My spot'), list, name, address, button('gold', '', () => {
      const item = spotItem(name.value, address.value);
      if (!item) return say(name.value.trim() ? 'That link doesn’t look right.' : 'Give it a name first.', true);
      if (add(item)) { name.value = address.value = ''; say('It’s up on your spot.'); }
    }, 'Put it up'), ...(theirs.length ? theirs : [heading('Friends'), el('p', { className: 'text', textContent: 'Friends’ spots show up here as they fill them.' })]));
}
function openMe() {
  const p = mine(), name = field('Your name', { maxLength: 40, value: p.name });
  const picture = button('photo', 'Change photo', () => pickPicture(128, 9000, true, photo => { saveProfile({ photo }); openMe(); }, text => say(text, true)), face(p.name || '?', p.photo, true));
  const say = show('My profile', 'Everyone in your rooms sees your name and photo.', picture, name, button('gold', '', () => {
    if (!name.value.trim()) return say('Type a name first.', true);
    saveProfile({ name: name.value.trim() });
    say('Saved.');
  }, 'Save'), button('row', '', openSocials, 'My socials'), button('row', '', openSpots, 'My spot'),
    button('row', '', () => openNumber(), myNumber() ? 'Phone number · ' + myNumber().number : 'Add my phone number'));
}
function openRoomSheet() {
  const room = book.rooms[here], owner = room.owner === book.self;
  const again = (text, run) => { let sure = false; return button('row bad', '', e => { if (!sure) { sure = true; e.currentTarget.textContent = 'Tap again to ' + text; } else { run(); close(); } }, text[0].toUpperCase() + text.slice(1)); };
  const say = show(room.name, room.locked ? 'Too many wrong PINs, so nobody new can join until the owner sets a new PIN.' : 'Send the code to invite someone. Tell them the PIN separately.',
    el('p', { className: 'code', textContent: room.code }), button('gold', '', () => native.share(invite(room)), 'Send invitation'),
    !room.locked && button('row', '', () => (myNumber() ? openInvite(room.room) : openNumber(() => openInvite(room.room))), 'Invite by phone number'),
    heading(room.members.length === 1 ? 'Just you so far' : room.members.length + ' people'),
    ...room.members.map(m => {
      const p = profileIn(room, m.id);
      return el('div', { className: 'pair' }, button('row who', '', () => (m.id === book.self ? openMe() : openPerson(m.id)), face(p.name, p.photo), p.name + (m.id === book.self ? ' (you)' : ''), m.id === room.owner && el('small', { textContent: 'Owner' })),
        owner && m.id !== book.self && button('plain', 'Remove ' + p.name, () => openRemove(m.id, p.name), 'Remove'));
    }),
    owner && heading('Owner'), owner && button('row', '', () => {
      const name = field('Room name', { maxLength: 60, value: room.name });
      const say = show('Rename room', '', name, button('gold', '', () => { if (!name.value.trim()) return say('Give the room a name.', true); act({ do: 'rename', room: room.room, name: name.value }); close(); }, 'Save'));
    }, 'Rename'),
    owner && button('row', '', () => {
      const pin = pinField('New PIN, 4 to 12 digits');
      const say = show('New PIN', 'The room also gets a new code. Everyone in it stays.', pin, button('gold', '', () => { if (!PIN.test(pin.value)) return say('A PIN is 4 to 12 digits.', true); act({ do: 'pin', room: room.room, pin: pin.value }); close(); }, 'Change'));
    }, 'New PIN'),
    owner ? again('close the room for everyone', () => act({ do: 'close', room: room.room })) : again('leave the room', () => act({ do: 'leave', room: room.room })));
}

// ---- phone numbers ----
function stored(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
const myNumber = () => stored('number');
const phoneField = label => field(label, { type: 'tel', inputMode: 'tel', autocomplete: 'tel' });
/** Runs one request with its button off, and shows what went wrong on the sheet. */
async function busy(b, say, working, task) {
  b.disabled = true;
  say(working);
  try { await task(); } catch (e) {
    // The directory forgets a phone when its number is registered somewhere else.
    if (e.code === 'not_registered' || e.code === 'wrong_phone') localStorage.removeItem('number');
    say(e.message, true);
  }
  b.disabled = false;
}
function openNumber(next) {
  const mine = myNumber();
  if (mine) {
    const drop = button('row bad', '', () => busy(drop, say, 'Removing…', async () => { await directory.remove(mine.token); localStorage.removeItem('number'); openMe(); }), 'Remove my number');
    const say = show('My phone number', mine.number + ' is registered to this phone. Registered people who know it can invite you to rooms.', drop);
    return;
  }
  const number = phoneField('Your phone number');
  const go = button('gold', '', () => {
    const full = normalizeNumber(number.value);
    if (!full) return say('Type your full number. Outside the US and Canada, start with + and the country code.', true);
    busy(go, say, 'Sending a code…', async () => {
      if (!await directory.ready()) throw new Error('Phone numbers can’t be registered right now. Try again later.');
      const started = await directory.start(full, book.address);
      if (go.isConnected) openCode(full, started.session, next);
    });
  }, 'Text me a code');
  const say = show('Add my phone number', 'Optional. Friends who have your number can then invite you to rooms without a code. We’ll text you six digits; your carrier may charge for the text.', number, go);
  number.focus();
}
function openCode(number, session, next) {
  const code = field('Six-digit code', { inputMode: 'numeric', maxLength: 7, autocomplete: 'one-time-code' });
  const go = button('gold', '', () => {
    const digits = code.value.replace(/\s/g, '');
    if (!/^\d{6}$/.test(digits)) return say('Type the six digits from the text.', true);
    busy(go, say, 'Checking…', async () => {
      const { token } = await directory.verify(session, number, digits);
      localStorage.setItem('number', JSON.stringify({ number, token }));
      if (!go.isConnected) return;
      if (next) next(); else { close(); toast('Your number is registered.'); }
    });
  }, 'Confirm');
  const say = show('Enter your code', 'We texted a code to ' + number + '. It works for ten minutes.', code, go, button('plain', '', () => openNumber(next), 'Use another number or send a new code'));
  code.focus();
}
function openInvite(room) {
  const number = phoneField('Their phone number');
  const go = button('gold', '', () => {
    const full = normalizeNumber(number.value);
    if (!full) return say('Type their full number. Outside the US and Canada, start with + and the country code.', true);
    busy(go, say, 'Looking…', async () => {
      const found = await directory.lookup(full, myNumber()?.token || ''), known = stored('found') || {}, before = known[full];
      const send = () => {
        localStorage.setItem('found', JSON.stringify({ ...known, [full]: found }));
        act({ do: 'invite', room, address: found.address });
        close();
        toast('Invitation sent. They get in once they accept it.');
      };
      if (!go.isConnected) return;
      if (before && (before.device !== found.device || before.address !== found.address)) {
        show('This number moved to a different phone', full + ' was registered on another phone since you last invited it. They may have a new phone, or someone else may have their number. Ask them another way first.', button('gold', '', send, 'Invite anyway'));
      } else send();
    });
  }, 'Invite');
  const say = show('Invite by phone number', 'They need to have added their number in Frozen Messenger. We check one number at a time and never upload your contacts.', number, go);
  number.focus();
}
function openRemove(member, name) {
  const room = here, pin = pinField('New PIN, 4 to 12 digits');
  const say = show('Remove ' + name + '?', 'The room gets a new code and PIN, so they can’t read new messages or come back. They keep what they already have.', pin, button('gold', '', () => {
    if (!PIN.test(pin.value)) return say('A PIN is 4 to 12 digits.', true);
    act({ do: 'remove', room, member, pin: pin.value });
    close();
  }, 'Remove'));
}

// ---- home ----
let opening = false;
const item = (name, label, text, run, main) => button('item' + (main ? ' main' : ''), '', run, icon(name), label, el('small', { textContent: text }));
const link = el('span', { className: 'link', textContent: 'Connecting…' });
const meSlot = button('me', 'My profile', () => openMe());
const waiting = el('div', { className: 'list' }), roomRow = el('div', { className: 'rooms' });
const count = el('span', { className: 'count' }), list = el('div', { className: 'people' });
const search = field('Search people…', { type: 'search', oninput: () => draw() });
const home = el('main', { id: 'home' },
  el('header', { className: 'head' }, el('h1', { className: 'word', textContent: 'Frozen' }), link, meSlot),
  el('nav', { className: 'menu' },
    item('lock', 'New room', 'Locked with a PIN', () => named(openCreate), true),
    item('door', 'Join room', 'With a code and PIN', () => named(() => openJoin())),
    item('spot', 'Spots', 'Put up your own stuff', () => named(openSpots)),
    item('link', 'My socials', 'Link your accounts', () => named(openSocials))),
  waiting, el('h2', { className: 'title', textContent: 'Rooms' }), roomRow, el('h2', { className: 'title' }, 'People', count), search, list);

const nodes = new Map();
/** Redraws a row only when it changed, and slides rows that move. */
function arrange(box, wanted) {
  const before = new Map([...box.children].map(n => [n.key, n.getBoundingClientRect()]));
  const next = wanted.map(([key, content, make]) => {
    const mark = JSON.stringify(content), had = nodes.get(key);
    if (had?.mark === mark) return had;
    const node = make();
    node.key = key;
    node.mark = mark;
    if (!had) { node.classList.add('in'); node.addEventListener('animationend', () => node.classList.remove('in'), { once: true }); }
    nodes.set(key, node);
    return node;
  });
  if (next.length === box.children.length && next.every((n, i) => n === box.children[i])) return;
  box.replaceChildren(...next);
  if (still()) return;
  for (const n of next) {
    const was = before.get(n.key), is = n.getBoundingClientRect();
    if (was && (was.top !== is.top || was.left !== is.left)) n.animate([{ transform: `translate(${was.left - is.left}px,${was.top - is.top}px)` }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}
const WAITING = { looking: 'Looking for the room…', asked: 'Asked to come in. Someone in the room has to have the app open.', notfound: 'Can’t find this room yet. Check the code, or wait if it’s brand new.' };
function draw() {
  link.hidden = book.online;
  const me = readProfile(book.profile);
  meSlot.replaceChildren(face(mine().name || '?', me.photo));
  arrange(waiting, Object.entries(book.invites).map(([code, i]) => ['i:' + code, i, () => el('div', { className: 'wait' },
    el('span', {}, el('b', { textContent: i.name }), (i.by || 'Someone') + ' invites you to this room'), button('plain', 'Decline ' + i.name, () => { act({ do: 'decline', code }); refresh(); draw(); }, 'No'),
    button('gold', 'Join ' + i.name, () => named(() => { act({ do: 'accept', code }); close(); refresh(); draw(); }), 'Join'))]).concat(Object.entries(book.waiting).map(([code, state]) => ['w:' + code, state, () => el('div', { className: 'wait' },
    el('span', {}, el('b', { textContent: code.slice(0, 9) + '…' }), WAITING[state]), button('plain', 'Stop joining', () => { act({ do: 'cancel', code }); refresh(); draw(); }, 'Cancel'))])));
  arrange(roomRow, rooms().map(r => ['r:' + r.room, [r.name, r.unread, r.members.length], () => button('room', '', () => enter(r.room), face(r.name, ''), el('b', { textContent: r.name }),
    el('span', { textContent: r.members.length === 1 ? 'Just you' : r.members.length + ' people' }), r.unread > 0 && el('i', { className: 'badge', textContent: r.unread }))]));
  if (!roomRow.children.length) roomRow.replaceChildren(el('p', { className: 'text', textContent: 'No rooms yet. Make one and send the code to your friends.' }));
  const all = people(), wanted = search.value.trim().toLowerCase(), now = Date.now() / 1000;
  count.textContent = all.length || '';
  search.hidden = all.length < 6;
  arrange(list, all.filter(p => p.name.toLowerCase().includes(wanted)).map(p => {
    const active = now - p.heard < 600, where = 'In ' + p.rooms.join(', ');
    return ['p:' + p.id, [p, active], () => {
      const star = button('star' + (p.starred ? ' on' : ''), (p.starred ? 'Remove from' : 'Add to') + ' favourites: ' + p.name, () => {
        const set = stars();
        if (!set.delete(p.id)) set.add(p.id);
        localStorage.setItem('stars', JSON.stringify([...set]));
        draw();
      }, icon('star'));
      star.setAttribute('aria-pressed', String(p.starred));
      return el('div', { className: 'person' }, button('open', '', () => openPerson(p.id), el('i', { className: 'dot' + (active ? ' live' : ''), title: active ? 'Wrote in the last 10 minutes' : '' }), face(p.name, p.photo),
        el('span', { className: 'about' }, el('b', { textContent: p.name }), el('span', { textContent: where }))), star);
    }];
  }));
  if (!all.length) list.replaceChildren(el('p', { className: 'text', textContent: 'Everyone in your rooms shows up here.' }));
}

// ---- a room ----
const roomName = el('b'), roomInfo = el('span'), messages = el('div', { className: 'messages' });
const box = el('textarea', { rows: 1, placeholder: 'Message', maxLength: 4000 });
box.setAttribute('aria-label', 'Message');
const chat = el('main', { id: 'chat', inert: true },
  el('header', { className: 'bar' }, button('round', 'Back', () => leaveScreen(), icon('back')), button('about', '', () => openRoomSheet(), roomName, roomInfo)),
  messages, el('div', { className: 'write' },
    button('round', 'Send a picture', () => pickPicture(1280, 180000, false, image => send({ image }), toast), icon('picture')), box, button('round gold', 'Send', () => sendText(), icon('send'))));
box.oninput = () => { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, 132) + 'px'; };
box.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(hover: hover)').matches) { e.preventDefault(); sendText(); } };
let log = [];

function enter(id) {
  if (!book.rooms[id]) return;
  here = id;
  act({ do: 'open', room: id });
  refresh();
  log = JSON.parse(native.history(id));
  drawRoom(false);
  document.body.classList.add('chatting');
  home.inert = true;
  chat.inert = false;
}
function leaveScreen() {
  here = '';
  act({ do: 'open', room: '' });
  document.body.classList.remove('chatting');
  home.inert = false;
  chat.inert = true;
  refresh();
  draw();
}
function send(body) { act({ do: 'say', room: here, body }); }
function sendText() {
  const text = box.value.trim();
  if (!text) return;
  send({ text });
  box.value = '';
  box.oninput();
  box.focus();
}
/** The last reaction each person gave each message. An empty one takes it back. */
export function reactions(entries) {
  const by = new Map();
  for (const m of entries) {
    if (typeof m.body.react !== 'string') continue;
    if (!by.has(m.body.react)) by.set(m.body.react, new Map());
    const one = by.get(m.body.react);
    if (REACTIONS.includes(m.body.emoji)) one.set(m.from, m.body.emoji); else one.delete(m.from);
  }
  return by;
}
function drawRoom(fresh) {
  const room = book.rooms[here];
  roomName.textContent = room.name;
  roomInfo.textContent = room.members.length === 1 ? 'Just you. Tap to invite someone' : room.members.length + ' people · tap for details';
  const low = !fresh || messages.scrollHeight - messages.scrollTop - messages.clientHeight < 90, given = reactions(log);
  let day = '', from = '';
  const said = log.filter(m => !('react' in m.body)), out = [], atEnd = low || said.at(-1)?.from === book.self;
  said.forEach((m, i) => {
    if (dayName(m.at) !== day) { out.push(el('p', { className: 'day', textContent: day = dayName(m.at) })); from = ''; }
    const own = m.from === book.self, p = profileIn(room, m.from);
    const picture = typeof m.body.image === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(m.body.image) && m.body.image;
    const marks = new Map();
    given.get(m.id)?.forEach((emoji, who) => marks.set(emoji, [...(marks.get(emoji) || []), who]));
    const bubble = button('bubble' + (picture ? ' pic' : ''), '', () => openReact(m.id, node), picture ? el('img', { src: picture, alt: 'Picture from ' + p.name, onload: () => { if (atEnd) messages.scrollTop = messages.scrollHeight; } }) : String(m.body.text || ''));
    const node = el('div', { className: 'msg' + (own ? ' own' : '') + (fresh && i === said.length - 1 ? ' new' : '') },
      !own && m.from !== from && el('span', { className: 'by' }, face(p.name, p.photo), p.name), bubble,
      marks.size > 0 && el('span', { className: 'marks' }, ...[...marks].map(([emoji, who]) => button('mark' + (who.includes(book.self) ? ' on' : ''), emoji + ' ' + who.length, () => send({ react: m.id, emoji: who.includes(book.self) ? '' : emoji }), emoji + (who.length > 1 ? ' ' + who.length : '')))),
      el('time', { textContent: new Date(m.at * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }));
    from = m.from;
    out.push(node);
  });
  messages.replaceChildren(...(out.length ? out : [el('p', { className: 'day', textContent: 'Nothing here yet. Say hi.' })]));
  if (atEnd) messages.scrollTop = messages.scrollHeight;
}
function openReact(id, node) {
  const had = document.querySelector('.react');
  had?.remove();
  if (had?.message === id) return;
  const bar = el('div', { className: 'react' }, ...REACTIONS.map(emoji => button('', emoji, () => { bar.remove(); send({ react: id, emoji }); }, emoji)));
  bar.message = id;
  node.append(bar);
  bar.scrollIntoView({ block: 'nearest' });
}

// ---- what the native side says ----
const OVER = { removed: 'You were removed from ', closed: 'The owner closed ', left: 'You left ' };
window.frozen = e => {
  refresh();
  if (e.event === 'room' && opening) { opening = false; close(); enter(e.room); openRoomSheet(); }
  if (e.event === 'refused') toast(e.left > 0 ? 'Wrong PIN. This room allows ' + e.left + ' more wrong ' + (e.left === 1 ? 'try.' : 'tries.') : 'This room isn’t letting anyone in right now. Ask the owner for a new PIN.');
  if (e.event === 'failed') { opening = false; toast('That didn’t work. Try again.'); }
  if (OVER[e.event]) {
    toast(OVER[e.event] + (e.name || 'the room') + '.');
    if (e.room === here) { close(); leaveScreen(); }
  }
  if (here && e.room === here && e.event === 'message') { log.push({ id: e.id, from: e.from, at: e.at, body: e.body }); drawRoom(true); }
  if (here && e.room === here && e.event === 'room') drawRoom(false);
  draw();
};
/** The phone's Back button. Returns whether there was something to go back from. */
window.frozenBack = () => {
  if (sheet) close(); else if (here) leaveScreen(); else return false;
  return true;
};

refresh();
document.body.replaceChildren(home, chat);
draw();
