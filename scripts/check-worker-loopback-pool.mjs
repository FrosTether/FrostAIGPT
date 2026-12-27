// Private internal check: two separately started sample-only workers using
// pinned actual local model artifacts. Simulates a transport outage only in
// the test adapter (does NOT stop or alter any worker).
import assert from "node:assert/strict";
import { database } from "../tests/database.ts";
import { probeWorker, workerPool } from "../lib/worker-pool.ts";
const ports = process.argv.slice(2, 4).map(Number), hash = process.argv[4];
if (ports.length !== 2 || new Set(ports).size !== 2 || ports.some(p=>!Number.isInteger(p)||p<1024||p>65535) ||
    !/^[a-f0-9]{64}$/.test(hash ?? "")) throw new Error("expected two distinct local ports and independently pinned model SHA256");
const origins = ["https://cpu1.example.com","https://cpu2.example.com"];
const pins = [];
for (let i=0;i<2;i++){
  const res=await fetch("http://127.0.0.1:"+ports[i]+"/v1/worker/manifest",{redirect:"manual"});
  assert.ok(res.ok); const m=await res.json(); assert.equal(m.model_sha256,hash);
  pins.push({origin:origins[i],pubkey_hex:m.pubkey_hex,model_name:m.model_name,model_sha256:m.model_sha256});
}
assert.notEqual(pins[0].pubkey_hex,pins[1].pubkey_hex);
const {db}=database(), cfg=JSON.stringify(pins);
let outage=null;
const actualLocal=(url,init)=>{
 const u=new URL(url), i=origins.indexOf(u.origin);
 assert.ok(i>=0 && ["/v1/worker/manifest","/v1/worker/sample"].includes(u.pathname));
 if(u.origin===outage)return Promise.resolve(new Response(null,{status:503}));
 return fetch("http://127.0.0.1:"+ports[i]+u.pathname,init);
};
for(let i=0;i<6;i++){
 let r=await probeWorker(db,cfg,actualLocal);
 if(r.status==="busy"){await new Promise(resolve=>setTimeout(resolve,61_000));r=await probeWorker(db,cfg,actualLocal);}
 console.log(JSON.stringify({probe:i+1,...r}));
 assert.equal(r.status,"passed");
}
let s=await workerPool(db,cfg);
const report=()=>s.candidates.map(c=>({origin:c.origin,samples:c.samples,passed:c.passed,latencyMs:c.latencyMs,reportedPiecesPerSecond:c.reportedPiecesPerSecond,ready:c.ready,score:c.score}));
console.log(JSON.stringify({ranked:report()}));
assert.ok(s.candidates.every(c=>c.samples===3 && c.passed===3 && c.ready));
outage=s.candidates[0].origin;
await new Promise(resolve=>setTimeout(resolve,61_000));
const failed=await probeWorker(db,cfg,actualLocal);
console.log(JSON.stringify({injectedOutage:outage,...failed}));
assert.equal(failed.status,"failed");
s=await workerPool(db,cfg);
console.log(JSON.stringify({afterOutage:report()}));
assert.notEqual(s.candidates[0].origin,outage);
assert.equal(s.candidates[1].ready,false);
const recovered=await probeWorker(db,cfg,actualLocal);
console.log(JSON.stringify({healthyWorkerSelected:recovered}));
assert.equal(recovered.status,"passed");
