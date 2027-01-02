// No private state is embedded in the public shell. All data comes from the owner API.
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FrostBox · DinoLink</title><link rel="stylesheet" href="/dino.css"><script defer src="/dino.js"></script></head>
<body><header><div class="row shell"><strong><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
<rect width="32" height="32" rx="10" fill="#086454"/><path d="M6 16h2m2-4v8m4-13v18m4-15v12m4-9v6m3-3h1" stroke="#a5f4d6" stroke-width="2" stroke-linecap="round"/></svg>FrostBox</strong>
<a href="https://dinolink.finux.tech/">DinoLink</a><a href="/?next=frostbox" id="login">Virgo sign-in</a></div></header>
<main class="shell"><section class="hero"><div><small>DINO · PERSONAL ASSISTANT</small>
<h1>Private inbox</h1><p id="state" role="status">Checking access…</p></div><button id="refresh">Refresh</button></section>
<div id="private" hidden><div class="columns"><section>
<div class="row tabs"><button id="open" aria-pressed="true">Inbox</button><button id="done" aria-pressed="false">Done</button>
<button id="logout">Sign out</button></div>
<div id="items"></div><button id="more" hidden>Load older prompts</button></section>
<aside><form id="add"><h2>New prompt</h2><div class="row"><select id="source" aria-label="Source"><option>Personal</option><option>GTL</option><option>Grokbot</option></select>
<select id="slot" hidden aria-label="Grokbot slot"></select></div>
<label for="prompt">Question or message</label><textarea id="prompt" required rows="4" maxlength="2000" placeholder="What can DINO help with?"></textarea>
<button class="green">Save to inbox</button></form>
<details><summary>Import prompts</summary><p>Choose a DinoLink JSON array of up to seven prompts. Each entry needs an ID, source and text. Grokbot entries also need a slot from 1 to 7.</p>
<input type="file" id="file" aria-label="JSON import" accept=".json,application/json"><button id="import">Import file</button></details>
<details open><summary>Connections</summary><div id="channels"></div><p>These show saved settings. Live delivery requires a connected provider.</p>
<button id="telnyx-check">Check Telnyx number</button><p id="telnyx-result" role="status"></p>
<a href="https://frost-box.apps.grok.bot/" target="_blank" rel="noopener noreferrer">Open Grokbot console ↗</a></details>
<details><summary>Caller guide</summary><p>After a supported free-call prompt, DINO identifies itself as AI and asks for consent. Say “yes” to ask a question, “hold on” for five seconds, “leave a message” to save a note, or “goodbye” to end.</p></details></aside>
</div></div></main></body></html>`;

const css = `
*{box-sizing:border-box} [hidden]{display:none!important} body{margin:0;background:#f4f7f6;color:#153631;font:16px/1.5 system-ui,sans-serif}
.shell{max-width:1080px;margin:auto;padding:0 24px}header{background:white;border-bottom:1px solid #dde6e2}
.row,strong{display:flex;gap:10px;align-items:center}header .row{height:74px;gap:24px}strong{font-size:21px;letter-spacing:-.8px}
a{color:#086454;font-weight:620;font-size:14px;text-underline-offset:4px}#login,#logout{margin-left:auto}
.hero{background:linear-gradient(110deg,#102d34,#135b50);color:white;border-radius:20px;padding:30px;margin:28px 0 22px;display:flex;align-items:center;justify-content:space-between;gap:12px;overflow-wrap:anywhere}
h1,h2,p{margin:0}h1{letter-spacing:-1.5px;font-size:clamp(29px,5vw,42px)}h2{letter-spacing:-.6px;font-size:20px}
small{font:600 12px/1.5 monospace;letter-spacing:1.3px;color:#a5f4d6}.hero p{color:#d4f7ee;font-size:14px}.hero button{background:#a5f4d6;color:#102d34;border:none}
button,select,input,textarea{font:inherit;color:inherit;max-width:100%;min-width:0}
button,select,textarea{padding:10px 14px;background:white;border-radius:10px;border:1px solid #cbdad6}
button,summary{font-size:14px;font-weight:630;cursor:pointer}button{min-height:44px}button:hover{border-color:#086454}
button:disabled{opacity:.55}button[aria-pressed=true],.green{background:#086454;color:white;border-color:#086454}
.columns{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:26px;margin-bottom:40px}aside,section{min-width:0}
article,form,details,.empty{background:white;padding:20px;border:1px solid #dde6e2;border-radius:16px;margin-bottom:14px}
.tabs{margin-bottom:15px}.actions{flex-wrap:wrap;gap:8px}.actions button{padding:8px 11px}
article p{white-space:pre-wrap;overflow-wrap:anywhere;font-size:18px;margin:12px 0 18px}article .meta{font-size:13px;color:#526962;overflow-wrap:anywhere}
article .answer{background:#e6f6ef;padding:14px;border-radius:10px;font-size:16px}article .warn{color:#994538}
label,details p,.empty{color:#526962;font-size:14px}label{display:block;margin-top:12px}
textarea{display:block;width:100%;resize:vertical;margin:6px 0 14px}select{flex:1;padding:9px}form .row,details p,input{margin:12px 0}
#channels .row{justify-content:space-between;border-bottom:1px solid #eef2f1;font-size:14px;padding:9px 0}
.on{color:#086454;font-weight:650}summary{font-size:16px}button:focus-visible,a:focus-visible{outline:3px solid #27b28c;outline-offset:3px}
@media(max-width:760px){.columns{grid-template-columns:1fr;gap:12px}.shell{padding:0 14px}.hero{padding:20px;flex-wrap:wrap;margin:18px 0}
header .row{gap:10px}header a{font-size:12px}strong{font-size:18px;gap:6px}.tabs{gap:6px}.tabs button{padding:8px 12px}article{padding:15px}}
`;

const js = String.raw`
const $ = id => document.getElementById(id);
const names = ['Gemini','Grok','Claude','OpenAI','Meta Muse','Frozen AI','Virgo'];
names.forEach((name,i) => $('slot').add(new Option((i+1)+' · '+name, i+1)));
let done=false, before=0, version=0, signedIn=false;
const status = message => $('state').textContent=message;
function node(tag, text, cls='') {
  const el=document.createElement(tag); el.textContent=text; el.className=cls; return el;
}
function lock() {
  version++; signedIn=false; $('private').hidden=true; $('items').replaceChildren(); $('channels').replaceChildren(); $('telnyx-result').textContent='';
  $('add').reset(); $('file').value=''; $('slot').hidden=true;
}
async function api(path, data) {
  const res=await fetch('/api/dino/'+path,{method:data?'POST':'GET',cache:'no-store',
    headers:{'x-finux':'build','content-type':'application/json'},body:data?JSON.stringify(data):undefined});
  if([401,403].includes(res.status)) lock();
  const result=await res.json();
  if(res.status===401 || result.code==='inbox_account'){
    $('login').textContent=res.status===401?'Sign in to Virgo':'Switch account';
    $('login').href='/?next=frostbox';
    if(res.status===401)throw Error('Choose Sign in to Virgo and open your original owner .wav file. Your account ID alone cannot open the inbox.');
  }else if(result.code==='inbox_setup'){
    $('login').textContent='Virgo';$('login').href='/';
  }else if(res.status===403){
    $('login').textContent='Account';$('login').href='/portal';
  }
  if(!res.ok) throw Error(result.error || 'Please try again.');
  return result;
}
function button(title,fn) {
  const b=node('button',title);
  b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){status(e.message);if(b.closest('article'))b.closest('article').querySelector('.warn').textContent=e.message}finally{b.disabled=false}};
  return b;
}
function card(item) {
  const el=node('article',''), actions=node('div','','row actions'), answer=node('p','','answer'), warning=node('div','','warn');
  warning.setAttribute('role','alert');answer.hidden=true;
  const label=[item.source,item.slot?names[item.slot-1]:'',item.alias,new Date(item.created).toLocaleString(),
    item.alert==='off'?'':'SMS alert '+item.alert].filter(Boolean).join(' · ');
  el.append(node('div',label,'meta'),node('p',item.text),actions,answer,warning);
  actions.append(button('Ask DINO',async()=>{
    warning.textContent='';answer.hidden=true;
    let result=await api(item.id+'/draft',{});
    if(!result.text && result.canAskGroq && confirm('No local lesson matched. Send just this prompt to Groq for a private draft?'))
      result=await api(item.id+'/draft',{allowGroq:true});
    answer.textContent=result.text ? result.provider+' · Draft only\n'+result.text : 'No local lesson matched. Nothing was sent to Groq.';
    answer.hidden=false;
  }));
  if('speechSynthesis' in window) actions.append(button('Read aloud',()=>{
    const voice=speechSynthesis.getVoices().find(v=>v.localService&&v.lang.startsWith('en'));
    if(!voice) throw Error('No local English voice is available.');
    speechSynthesis.cancel();
    const line=new SpeechSynthesisUtterance(answer.hidden?item.text:answer.textContent);line.voice=voice;speechSynthesis.speak(line);
  }));
  actions.append(button(done?'Restore':'Done',async()=>{await api(item.id+(done?'/restore':'/done'),{});await load()}),
    button('Clear',async()=>{if(confirm('Permanently clear this prompt from FrostBox?')){await api(item.id+'/clear',{});await load()}}));
  return el;
}
async function load(append=false, notice='') {
  const current=++version;
  try{
    const result=await api('inbox?done='+Number(done)+(append?'&before='+before:''));
    if(current!==version)return;
    signedIn=true;$('private').hidden=false;$('login').textContent='Virgo';$('login').href='/';
    $('open').setAttribute('aria-pressed',!done);$('done').setAttribute('aria-pressed',done);
    if(!append){newest=result.items[0]?.id || 0; $("items").replaceChildren()}
    result.items.forEach(i=>$('items').append(card(i)));
    if(!$('items').children.length)$('items').append(node('div',done?'No completed prompts.':'Your inbox is clear. Add a prompt or connect an incoming line.','empty'));
    before=result.items.at(-1)?.id || 0;$('more').hidden=!result.more;
    $('channels').replaceChildren();
    for(const [k,label] of Object.entries({groq:'Groq drafts (optional)',bridge:'Grokbot import API',inkbox:'Inkbox',sms:'Incoming texts (Twilio)',telnyx:'Incoming texts (Telnyx)',voice:'Voice settings',menu:'Free-call menu',alerts:'SMS alerts'})){
      const row=node('div',label,'row');row.append(node('span',result.channels[k]?'Configured':'Off',result.channels[k]?'on':''));$('channels').append(row);
    }
    status(notice || 'Ask DINO checks FrostWAIV lessons first. Drafts stay private. Nothing is sent to the caller.');
  }catch(e){status(e.message)}
}
$('telnyx-check').onclick=async()=>{
  const b=$('telnyx-check'),current=version;b.disabled=true;$('telnyx-result').textContent='Checking…';
  try{
    const r=await api('telnyx/status');
    if(current!==version||!signedIn)return;
    $('telnyx-result').textContent=!r.configured?'Telnyx key or receiving number not configured.':
      !r.owned?'The configured number was not found on this Telnyx account.':
      (r.active?'Number active. ':'Number found, not reported active. ')+
      (r.messagingAssigned?'Messaging profile assigned. ':'No messaging profile reported. ')+
      (r.voiceAssigned?'Voice connection assigned. ':'No voice connection reported. ')+
      (r.webhookConfigured?'Inbound signature settings configured. ':'Inbound signature settings incomplete. ')+
      'This is an account check, not a live delivery test.';
  }catch(e){if(current===version&&signedIn)$('telnyx-result').textContent='Telnyx status unavailable.'}finally{b.disabled=false}
};
$('source').onchange=()=>{$('slot').hidden=$('source').value!=='Grokbot'};
$('add').onsubmit=async e=>{
  e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;
  const row={id:crypto.randomUUID(),text:$('prompt').value,source:$('source').value};
  if(row.source==='Grokbot')row.slot=Number($('slot').value);
  try{await api('import',[row]);$('prompt').value='';done=false;await load(false,'Prompt saved.')}catch(e){status(e.message)}finally{b.disabled=false}
};
$('import').onclick=async()=>{
  const f=$('file').files[0];if(!f||f.size>65536)return status('Choose a JSON file up to 64 KiB.');
  try{const rows=JSON.parse(await f.text());if(!Array.isArray(rows))throw Error();
    const result=await api('import',rows);done=false;await load(false,'Added '+result.added+' prompts. Existing IDs were skipped.');
  }catch(e){status(e instanceof SyntaxError?'Check the JSON file.':e.message||'Expected an array of prompts.')}
};
$('logout').onclick=async()=>{
  lock();try{const r=await fetch('/api/auth/logout',{method:'POST',headers:{'x-finux':'build'}});if(!r.ok)throw Error();$('login').textContent='Sign in to Virgo';$('login').href='/?next=frostbox';status('Signed out.')}catch{status('Sign-out failed. Close this tab and sign out from Finux.')}
};
$('refresh').onclick=()=>load();$('open').onclick=()=>{done=false;load()};$('done').onclick=()=>{done=true;load()};$('more').onclick=()=>load(true);
addEventListener('pagehide',()=>{window.speechSynthesis?.cancel();lock()});
addEventListener('pageshow',e=>{if(e.persisted)load()});
setInterval(async()=>{
  if(!signedIn||done||document.hidden)return;
  try{const r=await api('inbox?done=0');if(r.items[0]&&r.items[0].id>newest)status('New prompt received. Refresh to review.')}catch(e){status(e.message)}
},30000);
let newest=0;
load();
`;

export function dinoPage(path: string) {
  if (path === "/dino.js") return { body: js, type: "text/javascript" };
  if (path === "/dino.css") return { body: css, type: "text/css" };
  return { body: html, type: "text/html" };
}
