// Checks for links people put on their profile. They come from other people, so a link labelled YouTube can only
// ever open youtube.com, and everything is an https address without a user name or port.
export const PLATFORMS = [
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
export const MAX_LINKS = 12;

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

// A person's spot: things of theirs to look at, each a title and a web address.
export const MAX_SPOT = 12;

/** Checks one thing for a spot. Returns null if the title or address can't be used. */
export function spotItem(title, address) {
  const name = String(title).replace(/\s+/g, ' ').trim().slice(0, 60);
  const url = socialUrl('Website', address);
  return name && url ? { title: name, url } : null;
}

export function title(link) {
  const { hostname, pathname } = new URL(link.url);
  return link.label === 'Website' ? hostname : link.label + ' · ' + pathname.replace(/^\/(add\/)?|\/$/g, '');
}

/** What of someone's profile may be shown. Anything that doesn't fit is left out. */
export function readProfile(raw) {
  const p = raw && typeof raw === 'object' ? raw : {}, list = v => (Array.isArray(v) ? v.slice(0, MAX_LINKS) : []);
  return {
    name: String(p.name || '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'No name yet',
    photo: typeof p.photo === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.photo) ? p.photo : '',
    links: list(p.links).map(l => ({ label: String(l?.label), url: socialUrl(l?.label, l?.url || '') })).filter(l => l.url),
    spots: list(p.spots).map(s => spotItem(s?.title || '', s?.url || '')).filter(Boolean)
  };
}
