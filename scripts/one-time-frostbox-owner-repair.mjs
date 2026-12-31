// One-time, owner-authorized repair. No token or binding values are printed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
const TARGET = "fk_2aa46d5e1be0b55bad16f6750e10e7bfbcb187fb";
const BEFORE = "a2e64ec03981ce8237322126e2161a07fc496692";
const ID = /^fk_[0-9a-f]{40}$/;
function plan(bindings) {
  if (!Array.isArray(bindings)) throw Error("bindings unavailable");
  const owner = bindings.filter(b=>b.name==="OWNER_USER_IDS");
  const dino = bindings.filter(b=>b.name==="DINO_OWNER_ID");
  if(owner.length!==1 || owner[0].type!=="plain_text" || typeof owner[0].text!=="string") throw Error("owner list not readable as text");
  if(dino.length>1 || dino.some(b=>b.type!=="plain_text" || typeof b.text!=="string")) throw Error("unexpected Dino binding type");
  const raw=owner[0].text;
  if(raw.length>12000 || /\x00/.test(raw) || !ID.test(TARGET)) throw Error("owner list cannot be safely passed");
  const ids=raw.split(",").map(s=>s.trim()).filter(Boolean);
  // Preserve every existing byte, even malformed entries; no old entry is removed or reinterpreted.
  const next=ids.includes(TARGET)?raw:(raw?raw+",":"")+TARGET;
  return {owners:next, already:ids.includes(TARGET)&&dino[0]?.text===TARGET};
}
function confirm(before,after,next) {
  const p=plan(after);
  if (!p.already || p.owners!==next) throw Error("owner bindings not verified");
  const unchanged = b => b.filter(x=>!["OWNER_USER_IDS","DINO_OWNER_ID"].includes(x.name)).map(x=>JSON.stringify([x.name,x.type,x.type==="plain_text"?x.text:x.type==="json"?x.json:null])).sort();
  if(JSON.stringify(unchanged(before))!==JSON.stringify(unchanged(after))) throw Error("other bindings changed; inspect production");
}
function selftest() {
  const old="fk_"+"a".repeat(40), other={name:"TELNYX_API_KEY",type:"secret_text"};
  const owner={name:"OWNER_USER_IDS",type:"plain_text",text:old};
  const before=[owner,other], p=plan(before);
  assert.equal(p.owners,old+","+TARGET); assert.equal(p.already,false);
  const after=[{...owner,text:p.owners},other,{name:"DINO_OWNER_ID",type:"plain_text",text:TARGET}];
  confirm(before,after,p.owners);
  assert.equal(plan(after).already,true);
  assert.equal(plan([{...owner,text:"broken"}]).owners,"broken,"+TARGET);
  assert.equal(plan([{...owner,text:""}]).owners,TARGET);
  assert.equal(plan([{...owner,text:"  "+old+" , invalid"}]).owners,"  "+old+" , invalid,"+TARGET);
  assert.throws(()=>plan([{...owner,type:"secret_text"}]));
  assert.throws(()=>plan([...before,{name:"DINO_OWNER_ID",type:"secret_text"}]));
  assert.throws(()=>confirm(before,after.filter(b=>b.name!=="TELNYX_API_KEY"),p.owners));
  assert.throws(()=>confirm(before,[...after,{name:"PUBLIC_URL",type:"plain_text",text:"changed"}],p.owners));
  console.log("Owner repair checks passed (10).");
}
async function getBindings() {
  const id=process.env.CLOUDFLARE_ACCOUNT_ID, token=process.env.CLOUDFLARE_API_TOKEN;
  if (!id || !/^[0-9a-f]{32}$/i.test(id) || !token) throw Error("existing deployment credentials unavailable");
  const url="https://api.cloudflare.com/client/v4/accounts/"+id+"/workers/scripts/frozengpt/settings";
  const response=await fetch(url,{headers:{authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(20000)});
  if(!response.ok) throw Error("Cloudflare settings read failed");
  const data=await response.json();
  if(!data.success || !Array.isArray(data.result?.bindings)) throw Error("Cloudflare settings unavailable");
  return data.result.bindings;
}
async function run() {
  // Only the approved push from the reviewed previous main commit can activate this code.
  if(process.env.GITHUB_EVENT_NAME!=="push" || process.env.GITHUB_REF!=="refs/heads/main" || process.env.REPAIR_PREVIOUS!==BEFORE) throw Error("not the approved repair push");
  const head=spawnSync("git",["ls-remote","origin","refs/heads/main"],{encoding:"utf8",timeout:20000});
  if(head.status!==0 || head.stdout.trim().split(/\s+/)[0]!==process.env.GITHUB_SHA) throw Error("main changed; stop");
  const before=await getBindings(), p=plan(before);
  if(p.already) { console.log("Both approved owner bindings already match. No configuration change."); return; }
  const deployed=spawnSync("npx",["--yes","wrangler@4","deploy","--keep-vars","--var","OWNER_USER_IDS:"+p.owners,"DINO_OWNER_ID:"+TARGET,"--message","One-time FrostBox owner repair"],{stdio:"ignore",timeout:180000});
  if(deployed.status!==0) throw Error("deployment failed; no automatic retry");
  let verified=false;
  for(let i=0;i<5;i++){await new Promise(r=>setTimeout(r,3000));try{confirm(before,await getBindings(),p.owners);verified=true;break}catch{}}
  if(!verified) throw Error("post-deploy binding verification failed");
  console.log("Verified owner allowlist and Dino owner match; all other binding names/types and plaintext configuration preserved.");
}
if(process.argv.includes("--self-test")) selftest();
else run().catch(e=>{console.error("Owner repair stopped:",e instanceof Error && ["bindings unavailable","owner list not readable as text","unexpected Dino binding type","owner list cannot be safely passed","not the approved repair push","main changed; stop","existing deployment credentials unavailable","Cloudflare settings read failed","Cloudflare settings unavailable","deployment failed; no automatic retry","post-deploy binding verification failed"].includes(e.message)?e.message:"unexpected error (details withheld)");process.exitCode=1;});
