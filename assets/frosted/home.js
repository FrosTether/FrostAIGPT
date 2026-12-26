// The first screen after sign-in: rooms, people and quick actions in one place.
//
// Converse still owns every conversation. This only lists what Converse knows
// and opens it, so nothing here stores messages. Names, messages and pictures
// come from other people and are always set as text or checked data URLs.

const ONLINE = ['online', 'chat'];
const STATUS_TEXT = { online: 'Online', chat: 'Online', away: 'Away', xa: 'Away', dnd: 'Do not disturb', offline: 'Offline' };
const JID = /^[^\s@/"'&:<>]{1,256}@[a-z0-9.-]{1,190}$/i;
const LOCK = 'M7 10V7a5 5 0 0 1 10 0v3h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h1zm2 0h6V7a3 3 0 0 0-6 0v3z';
const ICONS = {
  lock: LOCK,
  door: 'M5 3h10a1 1 0 0 1 1 1v4h-2V5H7v14h7v-3h2v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm12.5 5.5L21 12l-3.500 3.500-1.400-1.400 1.100-1.100H10v-2h7.200l-1.100-1.100 1.400-1.400z',
  friend: 'M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-4 0-7 2-7 4.500V20h14v-1.500C17 16 14 14 10 14zm9-7V4h-2v3h-3v2h3v3h2V9h3V7h-3z',
  link: 'M10.600 13.400a1 1 0 0 0 1.400 0l4-4a3 3 0 1 0-4.200-4.200l-1.300 1.200L9 5l1.300-1.300a5 5 0 1 1 7.100 7.100l-4 4a3 3 0 0 1-4.200 0l1.400-1.400zm2.800-2.800a1 1 0 0 0-1.400 0l-4 4a3 3 0 1 0 4.200 4.200l1.300-1.200L15 19l-1.300 1.300a5 5 0 1 1-7.100-7.100l4-4a3 3 0 0 1 4.200 0l-1.400 1.400z',
  spot: 'M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm12 0h1.800v2.600h2.700v1.800h-2.700V20H16v-2.600h-2.700v-1.800H16V13z',
  star: 'M12 3l2.700 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8L12 3z'
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export function shortTime(value, now = new Date()) {
  const time = new Date(value);
  if (!value || isNaN(time)) return '';
  if (time.toDateString() === now.toDateString()) return time.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (now - time < 6 * 864e5) return time.toLocaleDateString([], { weekday: 'short' });
  return time.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** Favourites, then the latest conversation, then who is online, then by name. */
export function sortPeople(people) {
  return [...people].sort((a, b) => b.starred - a.starred || (b.time || 0) - (a.time || 0) ||
    b.online - a.online || a.name.localeCompare(b.name));
}

export function homeScreen({ ui, getClient, rooms, socials, phone, backup, copy, startInChat }) {
  const { el, field, card, show, close } = ui;
  const api = () => getClient().api;
  const state = () => getClient().state;
  const me = () => api().user.jid().split('/')[0].toLowerCase();
  const button = (className, label, onclick, ...kids) => {
    const b = el('button', { className, type: 'button', onclick }, ...kids);
    if (label) b.setAttribute('aria-label', label);
    return b;
  };
  const starSlot = () => 'frosted_stars:' + me();
  const stars = () => { try { return new Set(JSON.parse(localStorage.getItem(starSlot()))); } catch { return new Set(); } };
  // Without a chosen name Converse shows the whole address; the part before @ reads better.
  const nameOf = model => { const shown = model.getDisplayName?.() || me(); return JID.test(shown) ? shown.split('@')[0] : shown; };
  const online = contact => ONLINE.includes(contact.getStatus());

  // ---- pieces ----
  function face(model, name) {
    const node = el('span', { className: 'fz-face' });
    paintFace(node, model, name);
    return node;
  }
  function paintFace(node, model, name) {
    const image = model?.vcard?.get('image'), type = model?.vcard?.get('image_type');
    const src = image && /^image\/(png|jpeg|gif|webp)$/.test(type || '') ? 'data:' + type + ';base64,' + image : '';
    const key = src || name;
    if (node.key === key) return;
    node.key = key;
    node.replaceChildren(src ? el('img', { src, alt: '' }) : (Array.from(name.trim())[0] || '?').toUpperCase());
  }
  const item = (name, title, text, run, main) => button('fz-item' + (main ? ' main' : ''), '', run, icon(name), title, el('small', { textContent: text }));

  const myDot = el('i', { className: 'fz-dot' });
  const myFace = el('span', { className: 'fz-face' });
  const link = el('span', { className: 'fz-link', hidden: true, textContent: 'Reconnecting…' });
  const requests = el('div', { className: 'fz-requests' });
  const roomRow = el('div', { className: 'fz-rooms' });
  const count = el('span', { className: 'fz-count' });
  const search = field('Search people…', 'search', 'off');
  const people = el('div', { className: 'fz-people' });
  const empty = el('div', { className: 'fz-empty' });
  const view = el('main', { id: 'home', hidden: true },
    el('header', { className: 'fz-head' }, el('h1', { className: 'fz-word', textContent: 'Frozen' }), link,
      button('fz-me', 'My profile', openMe, myFace, myDot)),
    el('nav', { className: 'fz-menu' },
      item('lock', 'New room', 'Locked with a PIN', () => rooms.create(), true),
      item('door', 'Join room', 'With a code and PIN', () => rooms.join()),
      item('friend', 'Add friend', 'Chat one to one', openAdd),
      item('spot', 'Spots', 'Put up your own stuff', openSpots),
      item('link', 'My socials', 'Link your accounts', () => socials.openMine())),
    requests,
    el('h2', { className: 'fz-title', textContent: 'Rooms' }), roomRow,
    el('h2', { className: 'fz-title' }, 'People', count), search, people, empty);
  document.body.append(view);
  search.oninput = draw;

  // ---- lists ----
  const nodes = new Map();
  function row(key, make) {
    if (!nodes.has(key)) {
      const node = make();
      node.classList.add('fz-in');
      node.style.setProperty('--n', Math.min(nodes.size, 10));
      node.addEventListener('animationend', () => node.classList.remove('fz-in'), { once: true });
      nodes.set(key, node);
    }
    return nodes.get(key);
  }
  /** Puts the rows in order. Rows that move slide to their new place. */
  function arrange(box, list) {
    const now = Array.from(box.children);
    if (now.length === list.length && now.every((n, i) => n === list[i])) return;
    const before = new Map(now.map(n => [n, n.getBoundingClientRect()]));
    box.replaceChildren(...list);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const n of list) {
      const was = before.get(n), is = n.getBoundingClientRect();
      if (was && (was.top !== is.top || was.left !== is.left)) {
        n.animate([{ transform: `translate(${was.left - is.left}px,${was.top - is.top}px)` }, { transform: 'none' }],
          { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
  }

  function describe(contact, starred) {
    const jid = contact.get('jid'), chat = state().chatboxes.get(jid), last = chat?.messages?.filter(m => m.get('body') || m.get('plaintext')).at(-1);
    const text = last && (last.get('plaintext') || last.get('body') || last.get('message'));
    return {
      jid, contact, chat, name: nameOf(contact), online: online(contact), starred: starred.has(jid),
      unread: chat?.get('num_unread') || 0,
      time: text ? new Date(last.get('time')).getTime() : 0,
      preview: text ? (last.get('sender') === 'me' ? 'You: ' : '') + text
        : contact.get('ask') === 'subscribe' ? 'Waiting for them to accept'
          : STATUS_TEXT[contact.getStatus()] || 'Offline'
    };
  }
  function personRow(p) {
    const node = row('p:' + p.jid, () => {
      const f = el('span', { className: 'fz-face' }), dot = el('i', { className: 'fz-dot' });
      const name = el('b'), preview = el('span', { className: 'fz-preview' });
      const time = el('time'), badge = el('span', { className: 'fz-badge' });
      const star = button('fz-star', '', () => toggleStar(p.jid), icon('star'));
      const n = el('div', { className: 'fz-person' }, button('fz-photo', '', () => openProfile(p.jid), f, dot),
        button('fz-open', '', () => openChat(p.jid), el('span', { className: 'fz-line' }, name, time), el('span', { className: 'fz-line' }, preview, badge)), star);
      n.parts = { f, dot, name, preview, time, badge, star, photo: n.firstChild };
      return n;
    });
    const q = node.parts;
    paintFace(q.f, p.contact, p.name);
    q.dot.className = 'fz-dot ' + p.contact.getStatus();
    q.photo.setAttribute('aria-label', p.name + ', ' + (STATUS_TEXT[p.contact.getStatus()] || 'Offline') + '. Open profile');
    q.name.textContent = p.name;
    q.preview.textContent = p.preview;
    q.time.textContent = shortTime(p.time);
    q.badge.textContent = p.unread || '';
    q.star.classList.toggle('on', p.starred);
    q.star.setAttribute('aria-label', (p.starred ? 'Remove from' : 'Add to') + ' favourites: ' + p.name);
    q.star.setAttribute('aria-pressed', String(p.starred));
    node.classList.toggle('unread', p.unread > 0);
    return node;
  }
  function roomCard(room) {
    const jid = room.get('jid');
    const node = row('r:' + jid, () => {
      const f = el('span', { className: 'fz-face' }), name = el('b'), info = el('span'), badge = el('span', { className: 'fz-badge' });
      const n = button('fz-room', '', () => room.maybeShow(true), f, name, info, badge);
      n.parts = { f, name, info, badge };
      return n;
    });
    const name = room.getDisplayName();
    const here = room.occupants?.filter(o => o.get('presence') === 'online').length || 0;
    paintFace(node.parts.f, room, name);
    node.parts.name.textContent = name;
    node.parts.info.textContent = here ? here + ' here now' : 'Tap to enter';
    node.parts.badge.textContent = room.get('num_unread') || room.get('num_unread_general') || '';
    return node;
  }
  function requestRow(contact) {
    return row('q:' + contact.get('jid'), () => {
      const jid = contact.get('jid'), name = nameOf(contact);
      const act = async (e, work) => {
        const all = e.currentTarget.parentNode.querySelectorAll('button');
        all.forEach(b => { b.disabled = true; });
        try { await work(); } catch { all.forEach(b => { b.disabled = false; }); }
      };
      return el('div', { className: 'fz-request' }, face(contact, name),
        el('span', { className: 'fz-who' }, el('b', { textContent: name }), el('span', { textContent: 'Wants to chat · ' + jid })),
        button('fz-no', 'Decline ' + name, e => act(e, () => contact.unauthorize()), 'No'),
        button('fz-yes', 'Accept ' + name, e => act(e, async () => {
          contact.authorize();
          await api().contacts.add({ jid, name });
          contact.save({ requesting: false });
        }), 'Accept'));
    });
  }

  let ready = false, queued = false, listening = false;
  function later() {
    if (queued || !ready) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; draw(); });
  }
  function draw() {
    const s = state();
    if (!ready || !s.roster || !s.chatboxes) return;
    const own = me(), starred = stars();
    const all = s.roster.filter(c => c.get('jid') !== own);
    const known = all.filter(c => !c.get('requesting'));
    arrange(requests, all.filter(c => c.get('requesting')).map(requestRow));
    arrange(roomRow, s.chatboxes.filter(c => c.get('type') === 'chatroom').map(roomCard));
    roomRow.dataset.empty = 'No rooms yet. Make one and send the code to your friends.';
    const list = sortPeople(known.map(c => describe(c, starred)));
    const wanted = search.value.trim().toLowerCase();
    const shown = list.filter(p => (p.name + ' ' + p.jid).toLowerCase().includes(wanted));
    arrange(people, shown.map(personRow));
    count.textContent = known.length ? list.filter(p => p.online).length + ' online · ' + known.length + ' total' : '';
    search.hidden = !known.length;
    empty.replaceChildren(...(known.length
      ? shown.length ? [] : [el('p', { textContent: 'Nobody by that name.' })]
      : [el('p', { textContent: 'Your friends show up here with a green dot when they’re online.' }),
        button('fk-gold', '', openAdd, 'Add your first friend')]));
    const profile = s.profile;
    if (profile) {
      paintFace(myFace, profile, nameOf(profile));
      myDot.className = 'fz-dot ' + (profile.get('show') || profile.get('presence') || profile.getStatus?.() || 'online');
    }
    place();
  }

  // ---- moving between home and a conversation ----
  const openBox = () => state().chatboxes?.find(c => c.get('id') !== 'controlbox' && c.get('type') !== 'controlbox' && !c.get('hidden') && !c.get('closed'));
  // Converse reopens saved rooms by itself after sign-in. Stay on the home screen until the person taps something.
  let touched = false, starts = 0;
  document.addEventListener('pointerdown', () => { touched = true; }, true);
  function place() {
    if (!touched) for (let box; (box = openBox());) box.save({ hidden: true });
    const inChat = !!openBox();
    document.body.classList.toggle('fz-chatting', inChat);
    view.inert = inChat;
  }
  /** The phone's Back button. Returns whether there was something to go back from. */
  function back() {
    if (ui.isOpen()) { close(); return true; }
    const modal = document.querySelector('converse-modals .modal.show');
    if (modal) { modal.querySelector('.modal-header button')?.click(); return true; }
    const box = ready && openBox();
    if (box) { box.save({ hidden: true }); return true; }
    return false;
  }
  async function openChat(jid) {
    close();
    await api().chats.open(jid, {}, true);
  }
  function toggleStar(jid) {
    const set = stars();
    if (!set.delete(jid)) set.add(jid);
    localStorage.setItem(starSlot(), JSON.stringify([...set]));
    draw();
  }

  // ---- sheets ----
  function profileCard(name, text, model, ...rows) {
    const c = card(name, text, ...rows);
    const f = face(model, name);
    f.classList.add('big');
    c.prepend(f);
    return c;
  }
  async function openProfile(jid) {
    const contact = state().roster.get(jid), name = nameOf(contact);
    const links = el('div', { className: 'fk-list' });
    const c = profileCard(name, (STATUS_TEXT[contact.getStatus()] || 'Offline') + ' · ' + jid, contact, links,
      button('fk-gold', '', () => openChat(jid), 'Message'));
    c.status('Loading…');
    show(c);
    try {
      const found = await socials.profileOf(jid);
      links.append(...found.items.map(socials.spotLink), ...found.links.map(socials.anchor));
      c.status(links.childElementCount ? 'They added these links themselves. Nobody checked them.' : 'No spot or socials yet.');
    } catch (error) { c.status(error.message, true); }
  }
  function openSpots() {
    const own = me();
    socials.openSpots(state().roster.filter(c => c.get('jid') !== own && !c.get('requesting')).map(c => ({ name: nameOf(c), jid: c.get('jid') })));
  }
  function openMe() {
    const profile = state().profile, address = me();
    const pick = el('div', { className: 'fz-status' });
    const paint = now => pick.replaceChildren(...[['online', 'Online'], ['away', 'Away'], ['dnd', 'Busy']].map(([value, label]) => {
      const b = button(value === now ? 'on' : '', '', async () => { paint(value); await api().user.status.set(value); later(); }, el('i', { className: 'fz-dot ' + value }), label);
      b.setAttribute('aria-pressed', String(value === now));
      return b;
    }));
    paint(profile.get('show') || 'online');
    const row = (label, run) => button('fk-row', '', run, label);
    const modal = name => () => { close(); api().modal.show(name, { model: profile }); };
    const editProfile = async () => {
      close();
      await api().modal.show('converse-profile-modal', { model: profile });
      // The dialog opens on its status page, which this sheet already covers.
      for (let frame = 0; frame < 60; frame++) {
        const tab = document.querySelector('converse-profile-modal #profile-tab');
        if (tab) return tab.click();
        await new Promise(requestAnimationFrame);
      }
    };
    const share = button('fk-gold', '', async () => {
      const done = await copy(inviteText(address));
      c.status(done ? 'Invite copied. Paste it to a friend.' : 'Couldn’t copy. Your address is ' + address, !done);
    }, 'Copy my invite');
    const c = profileCard(nameOf(profile), address, profile, pick, share,
      el('div', { className: 'fk-list' },
        row('Photo and name', editProfile),
        row('My socials', () => socials.openMine()),
        ...(phone.ready() ? [row('Phone number', () => phone.open())] : []),
        row('Chat backup', () => backup.open()),
        row('Advanced', modal('converse-user-settings-modal')),
        row('Sign out', () => { close(); api().user.logout(); })));
    show(c);
  }
  function openAdd() {
    const address = field('Their chat address (name@server)', 'text', 'off'), name = field('What do you call them? (optional)', 'text', 'off');
    address.autocapitalize = 'none';
    const go = button('fk-gold', '', async () => {
      const jid = address.value.trim().toLowerCase();
      if (!JID.test(jid)) return c.status('A chat address looks like name@server.', true);
      if (jid === me()) return c.status('That’s your own address.', true);
      go.disabled = true;
      try {
        await api().contacts.add({ jid, name: name.value.trim() || jid.split('@')[0] });
        close();
      } catch { c.status('Couldn’t add them. Check the address and try again.', true); go.disabled = false; }
    }, 'Send friend request');
    const c = card('Add a friend', 'They get a request and show up in your list once they accept.', address, name, go,
      ...(phone.ready() ? [button('fk-outline', '', () => phone.open(), 'Find by phone number')] : []),
      button('fk-outline', '', async () => {
        const done = await copy(inviteText(me()));
        c.status(done ? 'Invite copied. Paste it to a friend.' : 'Couldn’t copy. Your address is ' + me(), !done);
      }, 'Copy my invite instead'));
    show(c);
  }

  /** Tapping a message offers reactions, since a phone has no hover to reveal the message menu. */
  function reactOnTap(event) {
    const message = event.target.closest?.('converse-chat-message');
    if (!message || !event.target.closest('.chat-msg__body') || event.target.closest('a, button, img, video, audio, converse-reaction-picker')) return;
    if (String(getSelection())) return;
    message.querySelector('.chat-msg__action-reaction')?.click();
  }
  document.addEventListener('click', reactOnTap);

  function start() {
    const s = state();
    link.hidden = true;
    if (!ready) {
      ready = true;
      touched = startInChat && !starts++;
      for (const list of [s.roster, s.presences, s.vcards, s.profile, s.chatboxes]) list?.on('all', later);
      const follow = box => { box.messages?.on('add remove change', later); box.occupants?.on('add remove change', later); };
      s.chatboxes.forEach(follow);
      s.chatboxes.on('add', follow);
    }
    if (!listening) {
      listening = true;
      const a = api();
      a.listen.on('chatBoxInitialized', later);
      a.listen.on('chatRoomInitialized', later);
      a.listen.on('will-reconnect', () => { link.hidden = false; });
      a.listen.on('reconnected', () => { link.hidden = true; later(); });
    }
    view.hidden = false;
    document.body.classList.add('fz-home');
    draw();
  }
  function stop() {
    ready = false;
    nodes.clear();
    [requests, roomRow, people].forEach(n => n.replaceChildren());
    view.hidden = true;
    document.body.classList.remove('fz-home', 'fz-chatting');
  }
  return { start, stop, back };
}

export function inviteText(address) {
  return 'Chat with me on Frozen Messenger. Open Chat, tap Add friend and paste my address:\n' + address;
}
