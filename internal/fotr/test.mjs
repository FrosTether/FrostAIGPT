import * as f from './fotr.mjs';
import * as old from './legacy.mjs';
const check = x => { if (!x) throw Error('check failed'); };
async function reject(fn) { try { await fn(); } catch { return; } throw Error('accepted invalid input'); }
const input={jid:'test@example.invalid',password:'dummy',passphrase:'fictional 🔐 test'};
const a=await old.makeSoundKey(input), b=await f.openSoundKey(a.wav,input.passphrase);
check(a.id===b.id);
const c=await f.makeSoundKey({...input,existing:b});
check((await old.openSoundKey(c.wav,input.passphrase)).id===a.id);
const d=await old.makeSoundKey(input);
const other=await old.openSoundKey(d.wav,input.passphrase);
b.fotr.spki=other.fotr.spki;
await reject(()=>f.makeSoundKey({...input,existing:b}));
const broken=await old.makeSoundKey({...input,existing:b});
await reject(()=>f.openSoundKey(broken.wav,input.passphrase));
await reject(()=>f.openSoundKey(a.wav,'wrong'));
// Synthetic session for tests only. Production must use authenticated ratchet sessions.
const enc=new TextEncoder(), key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
const session={
 async seal(ctx,msg){const iv=crypto.getRandomValues(new Uint8Array(12));return new Uint8Array([...iv,...new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(ctx)},key,enc.encode(msg)))])},
 async open(ctx,p){return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:p.slice(0,12),additionalData:enc.encode(ctx)},key,p.slice(12)))}
};
const msg='Frosted ❄️ test', wav=await f.sealWaveMessage(session,msg);
check(await f.openWaveMessage(session,wav)===msg);
await reject(()=>f.openWaveMessage(session,a.wav));
await reject(()=>f.openSoundKey(wav,input.passphrase));
await reject(()=>f.openWaveMessage(session,wav.slice(0,-1)));
await reject(()=>f.sealWaveMessage({seal:()=>f.wavToBytes(a.wav)},msg));
await reject(()=>f.sealWaveMessage({seal:()=>new Uint8Array(8193)},msg));
for(const i of [0,4,6,25]) { const p=f.wavToBytes(wav);p[i]^=1;await reject(()=>f.openWaveMessage(session,f.bytesToWav(p))); }
console.log('PASS');
