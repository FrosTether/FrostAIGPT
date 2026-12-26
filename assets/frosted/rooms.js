// Chat rooms locked with a PIN. A room is a standard XMPP group chat (XEP-0045)
// whose password is the PIN, so the chat server itself refuses a wrong PIN.
//
// Servers do not reliably limit PIN guesses. The room code therefore ends in a
// long random part and the room is never listed: a stranger has to know the
// code before a PIN can be tried at all.

const ENTERED = 5, NICKNAME_REQUIRED = 2, PIN_REQUIRED = 3, DISCONNECTED = 4, DESTROYED = 6, BANNED = 7;
const MUC = 'http://jabber.org/protocol/muc';
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

export const validPin = pin => /^[0-9]{4,12}$/.test(pin);

/** Finds a room code in what was typed or pasted, including a whole invite message. */
export function findRoomCode(text) {
  const found = String(text).toLowerCase().match(/[a-z0-9._+-]{1,128}@[a-z0-9-]+(?:\.[a-z0-9-]+)+/);
  return found ? found[0] : '';
}

export function newRoomId(name) {
  const words = String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  // 32 letters, so each random byte maps to a letter without bias.
  const random = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => ALPHABET[b % 32]).join('');
  return (words || 'room') + '-' + random;
}

export function inviteText(name, code) {
  return 'Join my room "' + name + '" in Frozen Messenger. Open Chat, tap Rooms and paste this code:\n' + code +
    '\nI will send you the PIN separately.';
}

function errorCondition(error) {
  return ['item-not-found', 'not-authorized', 'forbidden', 'not-allowed', 'conflict', 'remote-server-not-found']
    .find(name => error?.querySelector?.(name) || error?.name?.toLowerCase().replace(/[^a-z]/g, '').startsWith(name.replace(/-/g, ''))) || '';
}

export function roomsPanel({ ui, getApi, copy }) {
  const { el, field, card, show, close } = ui;
  const connected = () => { const api = getApi(); return !!api && api.connection.connected(); };

  async function roomService() {
    const api = getApi();
    const domain = api.user.jid().split('/')[0].split('@').pop();
    const items = await api.disco.items(domain);
    for (const item of items.querySelectorAll('item')) {
      const jid = item.getAttribute('jid');
      try {
        const info = await api.disco.info(jid);
        const text = info.querySelector('identity[category="conference"][type="text"]');
        if (text && Array.from(info.querySelectorAll('feature')).some(f => f.getAttribute('var') === MUC)) return jid;
      } catch { /* An offline component is not the one we want. */ }
    }
    throw new Error('Your chat provider doesn’t offer rooms. You can still join a room someone else made.');
  }

  /** Resolves once we are in the room; rejects with a message for the person. */
  function entered(room) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('The room didn’t answer. Check your connection and try again.')), 30000);
      const finish = error => {
        clearTimeout(timer);
        room.session.off('change:connection_status', check);
        if (error) reject(error); else resolve(room);
      };
      const check = () => {
        const state = room.session.get('connection_status');
        if (state === ENTERED) finish();
        else if (state === PIN_REQUIRED) finish(new Error('That PIN is wrong.'));
        else if (state === NICKNAME_REQUIRED) finish(new Error('That name is already used in the room. Pick another.'));
        else if (state === BANNED) finish(new Error('You were banned from this room.'));
        else if (state === DESTROYED) finish(new Error('This room was closed for good.'));
        else if (state === DISCONNECTED) finish(new Error(room.session.get('disconnection_message') || 'Couldn’t enter the room.'));
      };
      room.session.on('change:connection_status', check);
      check();
    });
  }

  /** Waits for the server itself to report that the room asks for a password. */
  function locked(room) {
    return new Promise(resolve => {
      const done = ok => { clearTimeout(timer); room.features.off('change', check); resolve(ok); };
      const check = () => { if (room.features.get('passwordprotected')) done(true); };
      const timer = setTimeout(() => done(false), 15000);
      room.features.on('change', check);
      check();
    });
  }

  async function enter(jid, attrs) {
    const api = getApi();
    // Leave a half-joined copy first, so an earlier wrong PIN is not reused.
    const old = await api.rooms.get(jid);
    if (old?.isEntered()) return old;
    if (old) await old.close();
    const room = await api.rooms.create(jid, { ...attrs, hidden: true });
    try {
      return await entered(room);
    } catch (error) {
      await room.close();
      throw error;
    }
  }

  async function create(name, nick, pin) {
    const jid = newRoomId(name) + '@' + await roomService();
    const room = await enter(jid, {
      nick, name, password: pin, auto_configure: true,
      roomconfig: {
        roomname: name, passwordprotectedroom: true, roomsecret: pin, persistentroom: true,
        publicroom: false, membersonly: false, moderatedroom: false, whois: 'moderators'
      }
    });
    if (!await locked(room)) {
      await room.sendDestroyIQ().catch(() => {});
      await room.close();
      throw new Error('Your chat provider wouldn’t lock the room with a PIN, so it was not created.');
    }
    return room;
  }

  async function join(jid, nick, pin) {
    // Entering an unknown address would quietly create a new, unlocked room.
    try {
      await getApi().disco.info(jid);
    } catch (error) {
      const condition = errorCondition(error);
      if (condition === 'item-not-found' || condition === 'remote-server-not-found') throw new Error('There is no room with that code. Check it with whoever sent it.');
      throw new Error('Couldn’t reach that room. Try again in a moment.');
    }
    return enter(jid, { nick, password: pin });
  }

  async function changePin(room, pin) {
    const before = room.get('roomconfig') || {};
    // Only these two fields, so a room renamed since keeps its new name.
    room.save({ roomconfig: { passwordprotectedroom: true, roomsecret: pin } });
    try {
      await room.autoConfigureChatRoom();
    } catch (error) {
      room.save({ roomconfig: before });
      throw new Error('The PIN was not changed. Try again in a moment.');
    }
    room.save({ roomconfig: { ...before, passwordprotectedroom: true, roomsecret: pin }, password: pin });
    await getApi().bookmarks.set({ jid: room.get('jid'), password: pin }, false);
  }

  function pinField(label) {
    const input = field(label, 'text', 'off');
    input.inputMode = 'numeric';
    input.maxLength = 12;
    return input;
  }
  function nameField() {
    const input = field('Your name in the room', 'text', 'off');
    input.maxLength = 40;
    input.value = getApi().user.jid().split('@')[0];
    return input;
  }

  /** Runs one action from a card's button and shows what went wrong on the card. */
  function run(button, c, busy, work) {
    button.onclick = async () => {
      button.disabled = true;
      c.status(busy);
      try {
        await work();
      } catch (error) {
        c.status(error?.message || 'That didn’t work. Try again in a moment.', true);
      } finally {
        button.disabled = false;
      }
    };
  }
  const need = (ok, message) => { if (!ok) throw new Error(message); };

  function openCreate() {
    const name = field('Room name', 'text', 'off'), nick = nameField(), pin = pinField('PIN (4 to 12 digits)');
    name.maxLength = 60;
    const go = el('button', { className: 'fk-gold', textContent: 'Create room' });
    const c = card('New room', 'Only people with the room code and the PIN can get in. The chat provider that hosts the room can read what is said there.', name, nick, pin, go);
    run(go, c, 'Creating the room…', async () => {
      need(name.value.trim(), 'Give the room a name.');
      need(nick.value.trim(), 'Type the name others will see.');
      need(validPin(pin.value), 'Use 4 to 12 digits for the PIN.');
      openDetails(await create(name.value.trim(), nick.value.trim(), pin.value), name.value.trim());
    });
    show(c);
  }

  function openJoin() {
    const code = field('Room code or invite message', 'text', 'off'), nick = nameField(), pin = pinField('PIN');
    const go = el('button', { className: 'fk-gold', textContent: 'Join room' });
    const c = card('Join a room', 'Paste the code you were sent and type the PIN.', code, nick, pin, go);
    run(go, c, 'Joining…', async () => {
      const jid = findRoomCode(code.value);
      need(jid, 'That doesn’t look like a room code.');
      need(nick.value.trim(), 'Type the name others will see.');
      need(validPin(pin.value), 'The PIN is 4 to 12 digits.');
      const room = await join(jid, nick.value.trim(), pin.value);
      close();
      room.maybeShow(true);
    });
    show(c);
  }

  // A new room's name can arrive from the server after the room itself.
  function openDetails(room, name = room.getDisplayName()) {
    const jid = room.get('jid'), pin = room.get('password') || '';
    const invite = el('button', { className: 'fk-gold', textContent: 'Copy invite' });
    const rows = [
      el('p', { className: 'fk-code', textContent: jid }),
      el('p', { className: 'fk-code', textContent: pin ? 'PIN: ' + pin : 'This room has no PIN saved on this phone.' }),
      invite
    ];
    if (room.getOwnAffiliation() === 'owner') {
      rows.push(el('button', { className: 'fk-outline', textContent: 'Change PIN', onclick: () => openChangePin(room) }));
    }
    rows.push(el('button', { className: 'fk-outline', textContent: 'Go to room', onclick: () => { close(); room.maybeShow(true); } }));
    const c = card(name, 'Send the invite and the PIN in separate messages, so one leaked message isn’t enough to get in.', ...rows);
    run(invite, c, '', async () => {
      need(await copy(inviteText(name, jid)), 'Couldn’t copy. Press and hold the code above instead.');
      c.status('Invite copied. The PIN is not in it.');
    });
    show(c);
  }

  function openChangePin(room) {
    const pin = pinField('New PIN (4 to 12 digits)');
    const go = el('button', { className: 'fk-gold', textContent: 'Change PIN' });
    const c = card('Change PIN', 'People already in the room stay in. Anyone who comes back later needs the new PIN.', pin, go);
    run(go, c, 'Changing the PIN…', async () => {
      need(validPin(pin.value), 'Use 4 to 12 digits for the PIN.');
      await changePin(room, pin.value);
      openDetails(room);
    });
    show(c);
  }

  async function open() {
    if (!connected()) {
      show(card('Rooms', 'Sign in to your chat account first, then tap Rooms again.'));
      return;
    }
    const rows = [
      el('button', { className: 'fk-gold', textContent: 'Create a room', onclick: openCreate }),
      el('button', { className: 'fk-outline', textContent: 'Join with a code and PIN', onclick: openJoin })
    ];
    for (const room of await getApi().rooms.get()) {
      rows.push(el('button', { className: 'fk-row', textContent: room.getDisplayName(), onclick: () => { close(); room.maybeShow(true); } }));
    }
    show(card('Rooms', 'Private group chats that need a code and a PIN.', ...rows));
  }

  const signedIn = work => () => connected() ? work() : open();
  return { open, create: signedIn(openCreate), join: signedIn(openJoin), details: openDetails };
}
