// Two people use the rooms screens in a browser, over the app's own rooms code and two real Qore relay nodes.
// Usage: node ui-test.mjs QORE_RELAY_PROGRAM JAVA_CLASSPATH [FOLDER_FOR_PICTURES]      Needs Playwright.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const [relay, cp, pictures] = process.argv.slice(2), work = mkdtempSync(join(tmpdir(), 'rooms-ui-')), running = [];
const start = (cmd, ...args) => running.push(spawn(cmd, args, { stdio: 'ignore' }));
const browser = await chromium.launch();
try {
  execFileSync('bash', ['-c', `javac -nowarn -cp "${cp}" -d "${work}" src/org/smssecure/smssecure/relay/*.java tools/relay/UiPhone.java`], { stdio: 'pipe' });
  start(relay, work + '/a', '127.0.0.1:47401');
  start(relay, work + '/b', '127.0.0.1:47402', '127.0.0.1:47401');
  start('java', '-cp', cp + ':' + work, 'UiPhone', '47411', '127.0.0.1:47401');
  start('java', '-cp', cp + ':' + work, 'UiPhone', '47412', '127.0.0.1:47402');
  const errors = [];
  const phone = async (port) => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 1 })).newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => {
      if (location.hostname !== '127.0.0.1') return; // the stand-in is still starting
      const ask = (what, body = '') => { const x = new XMLHttpRequest(); x.open('POST', '/native/' + what, false); x.send(body); if (x.status !== 200) throw Error(what + ' refused'); return x.responseText; };
      window.FrozenRooms = { act: b => { ask('act', b); }, snapshot: () => ask('snapshot'), history: r => ask('history', r), share: t => { window.shared = t; },
        // Stands in for the phone number directory.
        directory: (id, method, path) => setTimeout(() => window.answered(id, 200, JSON.stringify({ '/v1/status': { ready: true }, '/v1/start': { session: 's', resendAfter: 60 }, '/v1/verify': { token: 't' }, '/v1/lookup': { address: window.friend + '@qore', device: 'd' } }[path])), 50) };
      setInterval(() => { for (const e of JSON.parse(ask('events'))) window.frozen(e); }, 150);
    });
    // The page may only talk to the app, so the stand-in needs the policy off.
    await page.route('**/index.html', async r => { const res = await r.fetch().catch(() => null); if (!res) return r.abort(); r.fulfill({ response: res, body: (await res.text()).replace("default-src 'none'", "default-src 'none';connect-src 'self'") }); });
    for (let i = 0; ; i++) try { await page.goto(`http://127.0.0.1:${port}/index.html`); break; } catch (e) { if (i > 40) throw e; await new Promise(r => setTimeout(r, 250)); }
    page.setDefaultTimeout(30_000);
    return page;
  };
  const [ann, bo] = await Promise.all([phone(47411), phone(47412)]);
  const tap = (p, name, exact = true) => p.getByRole('button', { name, exact }).click();
  const shot = async (p, name) => { if (pictures) { await p.waitForTimeout(450); await p.screenshot({ path: join(pictures, name + '.png') }); } };

  await shot(ann, '1-empty');
  await ann.locator('.item').first().click();
  await ann.getByLabel('Your name').fill('Ann');
  await tap(ann, 'Next');
  await ann.getByLabel('Room name').fill('Movie night');
  await ann.getByLabel('PIN, 4 to 12 digits').fill('4821');
  await ann.getByLabel('PIN again').fill('4822');
  await tap(ann, 'Make room');
  assert.equal(await ann.getByRole('status').textContent(), 'The two PINs are different.');
  await ann.getByLabel('PIN again').fill('4821');
  await tap(ann, 'Make room');
  await tap(ann, 'Send invitation');
  const invitation = await ann.evaluate(() => window.shared);
  assert.ok(!invitation.includes('4821'), 'the invitation leaves out the PIN');
  await shot(ann, '2-room-details');
  await tap(ann, 'Close');

  const comeIn = async pin => {
    await bo.locator('.item').nth(1).click();
    if (await bo.getByLabel('Your name').count()) { await bo.getByLabel('Your name').fill('Bo'); await tap(bo, 'Next'); }
    await bo.getByLabel('Room code').fill(invitation.replace(/\n/g, ' '));
    await bo.getByLabel('PIN').fill(pin);
    await tap(bo, 'Join');
  };
  await comeIn('0000');
  await bo.getByText('Wrong PIN. This room allows 19 more wrong tries.').waitFor();
  await comeIn('4821');
  await bo.locator('.room', { hasText: 'Movie night' }).click();
  await ann.getByText('2 people · tap for details').waitFor();

  await bo.getByLabel('Message').fill('<img src=x onerror=alert(1)> popcorn?');
  await tap(bo, 'Send');
  await ann.getByText('popcorn?').waitFor();
  await ann.getByText('popcorn?').click();
  await tap(ann, '🔥');
  await bo.getByRole('button', { name: '🔥 1' }).waitFor();
  await ann.getByLabel('Message').fill('Yes! 8 o’clock at mine');
  await tap(ann, 'Send');
  await bo.getByText('8 o’clock').waitFor();
  const chooser = bo.waitForEvent('filechooser');
  await tap(bo, 'Send a picture');
  await (await chooser).setFiles({ name: 'p.png', mimeType: 'image/png', buffer: await ann.screenshot() });
  await ann.getByAltText('Picture from Bo').waitFor();
  await shot(ann, '3-room');

  // Back goes to the home screen; Bo's Spot and socials show up there.
  assert.equal(await ann.evaluate(() => window.frozenBack()), true);
  assert.equal(await ann.evaluate(() => window.frozenBack()), false);
  await bo.evaluate(() => window.frozenBack());
  await bo.locator('.item').nth(2).click();
  await bo.getByLabel('What is it? (My song, my page…)').fill('My beat');
  await bo.getByLabel('Link to it').fill('soundcloud.com/bo/beat');
  await tap(bo, 'Put it up');
  await tap(bo, 'Close');
  await bo.locator('.item').nth(3).click();
  await bo.getByLabel('Username or link').fill('@bo');
  await tap(bo, 'Add');
  await ann.waitForFunction(() => window.FrozenRooms.snapshot().includes('youtube.com/@bo'));
  await tap(bo, 'Close');
  await bo.locator('.room').click();
  await bo.getByLabel('Message').fill('Look at my spot');
  await tap(bo, 'Send');
  await ann.locator('.badge', { hasText: '1' }).waitFor();
  await shot(ann, '4-home');
  await ann.locator('.person .open').click();
  await ann.getByText('My beat').waitFor();
  await shot(ann, '5-person');
  await tap(ann, 'Close');

  // Removing Bo takes the room off Bo's phone.
  await ann.locator('.room').click();
  await ann.locator('.bar .about').click();
  await tap(ann, 'Remove Bo');
  await ann.getByLabel('New PIN, 4 to 12 digits').fill('9999');
  await tap(ann, 'Remove');
  await bo.getByText('You were removed from Movie night.').waitFor();
  assert.equal(await bo.locator('.room').count(), 0);

  // Ann registers a number, then asks Bo back in by phone number.
  await ann.evaluate(a => { window.friend = a; }, await bo.evaluate(() => JSON.parse(window.FrozenRooms.snapshot()).address));
  await ann.locator('.bar .about').click();
  await tap(ann, 'Invite by phone number');
  await ann.getByLabel('Your phone number').fill('202 555 0101');
  await tap(ann, 'Text me a code');
  await ann.getByLabel('Six-digit code').fill('123456');
  await tap(ann, 'Confirm');
  await ann.getByLabel('Their phone number').fill('202 555 0102');
  await tap(ann, 'Invite');
  await bo.getByText('Ann invites you to this room').waitFor();
  await shot(bo, '6-invited');
  await tap(bo, 'Join Movie night');
  await bo.locator('.room', { hasText: 'Movie night' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Rooms screens passed with two people.');
} finally {
  await browser.close();
  running.forEach(p => p.kill());
  rmSync(work, { recursive: true, force: true });
}
