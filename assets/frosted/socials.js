// Links to someone's other accounts, kept in their public chat profile.
//
// They are stored as readable lines in the profile's description (vCard DESC),
// because every XMPP server keeps that field and room servers pass profile
// requests on without revealing the person's chat address.
//
// Links written by other people are untrusted. They go through the same checks
// as our own, so a line labelled YouTube can only ever open youtube.com.

const VCARD = 'vcard-temp';
const PLATFORMS = [
  { label: 'YouTube', hosts: ['youtube.com', 'youtu.be'], url: h => 'https://www.youtube.com/@' + h },
  { label: 'Instagram', hosts: ['instagram.com'], url: h => 'https://www.instagram.com/' + h },
  { label: 'TikTok', hosts: ['tiktok.com'], url: h => 'https://www.tiktok.com/@' + h },
  { label: 'Snapchat', hosts: ['snapchat.com'], url: h => 'https://www.snapchat.com/add/' + h },
  { label: 'X', hosts: ['x.com', 'twitter.com'], url: h => 'https://x.com/' + h },
  { label: 'Facebook', hosts: ['facebook.com', 'fb.com'], url: h => 'https://www.facebook.com/' + h },
  { label: 'Twitch', hosts: ['twitch.tv'], url: h => 'https://www.twitch.tv/' + h },
  { label: 'Discord', hosts: ['discord.gg', 'discord.com'], hint: 'Discord invite link' },
  { label: 'Website', hosts: null, hint: 'Website address' }
];
const MAX_LINKS = 12;

const onHost = (host, allowed) => allowed.some(h => host === h || host.endsWith('.' + h));

/** Returns a safe https link for a username or address, or '' if it doesn't fit the platform. */
export function socialUrl(label, text) {
  const platform = PLATFORMS.find(p => p.label === label);
  const value = String(text).trim();
  if (!platform || !value || value.length > 300 || /\s/.test(value)) return '';
  const first = value.replace(/^https?:\/\//i, '').split(/[/?#]/)[0].toLowerCase();
  const isAddress = /^https?:\/\//i.test(value) || !platform.url || onHost(first, platform.hosts);
  if (!isAddress) {
    const handle = value.replace(/^@/, '');
    return /^[A-Za-z0-9._-]{1,60}$/.test(handle) ? platform.url(handle) : '';
  }
  let url;
  try { url = new URL('https://' + value.replace(/^https?:\/\//i, '')); } catch { return ''; }
  if (url.username || url.password || url.port || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(url.hostname)) return '';
  if (platform.hosts && (!onHost(url.hostname, platform.hosts) || url.pathname === '/')) return '';
  return url.href;
}

/** Splits a profile description into social links and whatever else was written there. */
export function readSocials(description) {
  const links = [], other = [];
  for (const line of String(description || '').split('\n')) {
    const match = line.match(/^([A-Za-z]+): (https:\/\/\S+)$/);
    const url = match ? socialUrl(match[1], match[2]) : '';
    if (url && links.length < MAX_LINKS) links.push({ label: match[1], url });
    else if (!url) other.push(line);
  }
  return { links, other: other.join('\n').trim() };
}

export function writeSocials(links, other) {
  return [other, ...links.map(l => l.label + ': ' + l.url)].filter(Boolean).join('\n');
}

function title(link) {
  const { hostname, pathname } = new URL(link.url);
  return link.label === 'Website' ? hostname : link.label + ' · ' + pathname.replace(/^\/(add\/)?|\/$/g, '');
}

export function socialsPanel({ ui, getApi, getEnv }) {
  const { el, field, card, show } = ui;

  /** The raw profile, or null if this account has none yet. Any other failure throws. */
  async function fetchProfile(jid) {
    const { $iq } = getEnv();
    const query = $iq(jid ? { type: 'get', to: jid } : { type: 'get' }).c('vCard', { xmlns: VCARD });
    try {
      return (await getApi().sendIQ(query)).querySelector('vCard');
    } catch (error) {
      if (error?.querySelector?.('item-not-found')) return null;
      throw new Error('Couldn’t load the profile. Try again in a moment.');
    }
  }
  const direct = (profile, names) => Array.from(profile?.children || []).filter(e => names.includes(e.localName));
  // Prosody hands DESC back as NOTE.
  const description = profile => direct(profile, ['DESC', 'NOTE']).map(e => e.textContent).join('\n');

  async function saveOwn(links, other) {
    const { $iq } = getEnv();
    const text = writeSocials(links, other);
    // Start from the whole profile, so the picture and name are kept.
    const profile = await fetchProfile() || $iq({}).c('vCard', { xmlns: VCARD }).node;
    direct(profile, ['DESC', 'NOTE']).forEach(e => e.remove());
    if (text) {
      const desc = profile.ownerDocument.createElementNS(VCARD, 'DESC');
      desc.textContent = text;
      profile.append(desc);
    }
    await getApi().sendIQ($iq({ type: 'set' }).cnode(profile));
  }

  /** Converse rewrites the whole profile when a name or picture is saved; put the links back. */
  function keepOnProfileSave(api) {
    const set = api.vcard.set;
    api.vcard.set = async function (jid, data) {
      const own = jid && jid.split('/')[0] === api.user.jid().split('/')[0];
      const kept = own ? readSocials(description(await fetchProfile())) : null;
      const result = await set.call(this, jid, data);
      if (kept && (kept.links.length || kept.other)) await saveOwn(kept.links, kept.other);
      return result;
    };
  }

  const anchor = link => el('a', { className: 'fk-row', href: link.url, target: '_blank', rel: 'noopener noreferrer', textContent: title(link) });

  async function openMine() {
    if (!getApi()?.connection.connected()) {
      show(card('My socials', 'Sign in to your chat account first, then tap My socials again.'));
      return;
    }
    let mine;
    try { mine = readSocials(description(await fetchProfile())); }
    catch (error) { show(card('My socials', error.message)); return; }

    const list = el('div', { className: 'fk-list' });
    const select = el('select', { className: 'fk-input' }, ...PLATFORMS.map(p => el('option', { value: p.label, textContent: p.label })));
    select.setAttribute('aria-label', 'Social account');
    const input = field('', 'text', 'off');
    input.autocapitalize = 'none';
    const hint = () => {
      const text = PLATFORMS.find(p => p.label === select.value).hint || 'Username or link';
      input.placeholder = text;
      input.setAttribute('aria-label', text);
    };
    select.onchange = hint;
    hint();
    const add = el('button', { className: 'fk-gold', textContent: 'Add' });
    const c = card('My socials', 'Anyone who knows your chat address or shares a room with you can see these. Add only what you’re happy to share.', list, select, input, add);

    async function save(links, done) {
      add.disabled = true;
      list.querySelectorAll('button').forEach(b => { b.disabled = true; });
      c.status('Saving…');
      try {
        await saveOwn(links, mine.other);
        mine = { ...mine, links };
        input.value = '';
        c.status(done);
      } catch (error) {
        c.status('Not saved. Try again in a moment.', true);
      }
      add.disabled = false;
      draw();
    }
    function draw() {
      list.replaceChildren(...mine.links.map(link => {
        const remove = el('button', { className: 'fk-link', textContent: 'Remove', onclick: () => save(mine.links.filter(l => l !== link), 'Removed.') });
        remove.setAttribute('aria-label', 'Remove ' + title(link));
        return el('div', { className: 'fk-pair' }, anchor(link), remove);
      }));
    }
    add.onclick = () => {
      const url = socialUrl(select.value, input.value);
      if (!url) return c.status('That doesn’t look right for ' + select.value + '.', true);
      if (mine.links.some(l => l.url === url)) return c.status('You already added that one.', true);
      if (mine.links.length >= MAX_LINKS) return c.status('You can add up to ' + MAX_LINKS + ' links.', true);
      save([...mine.links, { label: select.value, url }], 'Added to your profile.');
    };
    draw();
    show(c);
  }

  /** Shows links for one contact, or for everyone in a room. */
  async function openFor(heading, people) {
    const list = el('div', { className: 'fk-list' });
    const c = card(heading, 'These links were added by the people themselves. Nobody checked that the accounts are theirs.', list);
    c.status('Loading…');
    show(c);
    let failed = 0;
    await Promise.all(people.map(async ({ name, jid }) => {
      try {
        const { links } = readSocials(description(await fetchProfile(jid)));
        if (links.length) list.append(el('div', { className: 'fk-person' }, el('h3', { textContent: name }), ...links.map(anchor)));
      } catch { failed++; }
    }));
    c.status(failed ? 'Some profiles couldn’t be loaded.' : list.childElementCount ? '' : 'No socials added yet.', !!failed);
  }

  return { openMine, openFor, keepOnProfileSave };
}
