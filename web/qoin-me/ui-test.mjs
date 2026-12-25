import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';
const dir = process.argv[2] || '../../android/qoin-me/app/src/main/assets/www';
const html = fs.readFileSync(`${dir}/index.html`, 'utf8').replace('<script src="app.js"></script>', '');
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
Object.defineProperty(w, 'crypto', { value: webcrypto });
w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
const saved = [];
w.URL.createObjectURL = () => 'blob:x'; w.URL.revokeObjectURL = () => {};
w.scrollTo = () => {}; w.confirm = () => true;
w.QoinBridge = { saveFile: (name, b64, mime) => { saved.push({ name, mime, bytes: Buffer.from(b64, 'base64') }); setTimeout(() => w.qoinSaved(true), 0); } };
w.eval(fs.readFileSync(`${dir}/app.js`, 'utf8'));
const $ = (id) => w.document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vis = () => ['home','tone','pw','phrase','confirm','busy','done','check'].filter((s) => !$(s).hidden).join();
const ids = (el) => [...$(el).querySelectorAll('.id code')].map((c) => c.textContent);
const ok = (c, m) => { if (!c) { console.log('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };

// password way
$('go-make').click(); $('tones').children[2].click(); ok(vis() === 'pw', 'tone -> password screen');
$('pw1').value = 'short'; $('pw2').value = 'short'; await $('go-make-pw').onclick(); ok(/12/.test($('pw-err').textContent), 'short password refused');
$('pw1').value = 'my dog eats pancakes'; $('pw2').value = 'my dog eats pancake'; await $('go-make-pw').onclick(); ok(/not the same/.test($('pw-err').textContent), 'mismatch refused');
$('pw2').value = 'my dog eats pancakes';
let t = Date.now(); await $('go-make-pw').onclick(); ok(vis() === 'done', `key made (${Date.now() - t} ms)`);
const made = ids('ids-made'); ok(made[0].startsWith('FR-') && made[2] === '396 Hz', 'IDs shown ' + made[0]);
ok(!$('backup-box').hidden && $('pw1').value === '', 'backup button shown, password cleared');
$('save-backup').click(); await sleep(10); $('save').click(); await sleep(10);
ok(saved[0].name === 'qoin-me-backup.json' && saved[0].mime === 'application/json', 'backup saved as json');
ok(saved[1].name === 'qoin-me-key-396hz.wav' && saved[1].bytes.length === 768044, 'key sound saved');
$('show-words').click(); const words = [...$('done-words').children].map((l) => l.textContent); ok(words.length === 25, 'optional words shown');
fs.writeFileSync('/tmp/qoinme-test-key.wav', saved[1].bytes); fs.writeFileSync('/tmp/qoinme-test-words.txt', words.join(' ')); fs.writeFileSync('/tmp/qoinme-test-backup.json', saved[0].bytes);
$('finish').click(); ok(vis() === 'home', 'done -> home');

// restore from backup + password
$('go-check').click();
const backupText = saved[0].bytes.toString();
Object.defineProperty($('bfile'), 'files', { value: [{ name: 'qoin-me-backup.json', size: backupText.length, text: async () => backupText }], configurable: true });
await $('bfile').onchange();
$('bpw').value = 'wrong password here'; await $('go-open').onclick(); ok(/does not open/.test($('check-err').textContent), 'wrong password refused');
$('bpw').value = 'my dog eats pancakes'; await $('go-open').onclick();
ok(JSON.stringify(ids('ids-checked')) === JSON.stringify(made), 'backup restores the same IDs');
$('save-restored').click(); await sleep(10); ok(saved[2].bytes.length === 768044, 'key sound made again from backup');

// key sound + words
$('mode-words').click();
Object.defineProperty($('file'), 'files', { value: [{ name: 'k.wav', size: 1, arrayBuffer: async () => new Uint8Array(saved[1].bytes).buffer }], configurable: true });
await $('file').onchange(); $('check-words').value = words.join(' '); await $('go-open').onclick();
ok(JSON.stringify(ids('ids-checked')) === JSON.stringify(made), 'sound + words gives the same IDs');

// paper way still works
$('go-make').click(); $('tones').children[0].click(); $('go-words').click(); ok(vis() === 'phrase', 'paper option opens the words');
const pw = [...$('words').children].map((l) => l.textContent);
$('wrote').checked = true; $('wrote').dispatchEvent(new w.Event('change')); $('go-confirm').click();
for (const inp of $('asks').querySelectorAll('input')) inp.value = pw[+inp.dataset.i];
await $('go-lock').onclick(); ok(vis() === 'done' && $('backup-box').hidden && $('show-words').hidden, 'paper key made, no backup');
