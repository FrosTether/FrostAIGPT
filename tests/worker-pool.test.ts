import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign as nodeSign, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { database } from "./database.ts";
import { sha256Hex } from "../lib/access.ts";
import { workerPins, verifyManifest, verifySample, samplePrompt, workerPool, probeWorker, scheduledWorkerProbe, type WorkerPin } from "../lib/worker-pool.ts";

const vector = JSON.parse(readFileSync(new URL("./fixtures/worker-python-v1.json", import.meta.url), "utf8"));
function identity(byte: number, origin: string) {
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"), Buffer.alloc(32,byte)]), type:"pkcs8", format:"der" });
  const pub = createPublicKey(privateKey).export({type:"spki",format:"der"}).subarray(-32).toString("hex");
  const pin: WorkerPin = { origin, pubkey_hex: pub, model_name: "Qwen3.5-9B", model_sha256: "a".repeat(64) };
  const sign = (body: Record<string, unknown>) => ({
    ...body, signature: nodeSign(null, Buffer.from("{" + Object.keys(body).sort().map(k => JSON.stringify(k)+":"+JSON.stringify(body[k])).join(",")+"}"),privateKey).toString("hex"),
  });
  return {pin,sign};
}
const one = identity(0x61,"https://one.example.com");
const two = identity(0x62,"https://two.example.com");
const cfg = JSON.stringify([one.pin,two.pin]);
const NOW=vector.now as number;

async function manifest(id: typeof one, now:number) {
  return id.sign({
    kind:"frozen-worker-manifest-v1",proof_level:"self_attested",worker_id:(await sha256Hex("unused")).slice(0,24),
    pubkey_hex:id.pin.pubkey_hex,model_name:id.pin.model_name,model_sha256:id.pin.model_sha256,
    network:"OM-REHEARSAL",endpoint:"http://127.0.0.1:8723",tier:"public",node_tip:null,price_qoin_per_1k_tokens:0,issued_at:Math.floor(now/1000)
  });
}
async function workerId(pin: WorkerPin) {
  return Buffer.from(await crypto.subtle.digest("SHA-256",Buffer.from(pin.pubkey_hex,"hex"))).toString("hex").slice(0,24);
}
async function signedManifest(id: typeof one, now: number) {
  const {signature,...body}=await manifest(id,now);
  return id.sign({...body,worker_id:await workerId(id.pin)});
}
async function receipt(id:typeof one, nonce:string, now:number, overrides:Record<string,unknown>={}) {
  return id.sign({kind:"frozen-inference-receipt-v1",proof_level:"self_attested",receipt_id:"rcpt-"+nonce.slice(0,16),
    worker_id:await workerId(id.pin),pubkey_hex:id.pin.pubkey_hex,model_name:id.pin.model_name,model_sha256:id.pin.model_sha256,
    network:"OM-REHEARSAL",node_tip:null,request_id:nonce,input_tokens:Math.floor(samplePrompt(nonce).length/4),output_tokens:18,count_method:"estimated_input_chars_and_output_stream_pieces",
    prompt_sha256:await sha256Hex(samplePrompt(nonce)),output_sha256:await sha256Hex(nonce),timestamp:Math.floor(now/1000),...overrides});
}

test("Python signed v1 float manifest and signed receipt verify using exact upstream wire schema",async()=>{
  assert.equal(one.pin.pubkey_hex,vector.manifest.pubkey_hex);
  assert.equal(await verifyManifest(vector.manifest,one.pin,NOW),true);
  assert.equal(await verifySample(vector.receipt,one.pin,vector.nonce,NOW,NOW+100),true);
  assert.equal(await verifyManifest(vector.manifest,two.pin,NOW),false);
  assert.equal(await verifyManifest({...vector.manifest,tier:"private"},one.pin,NOW),false);
  assert.equal(await verifyManifest(vector.manifest,one.pin,NOW+300_000),false);
  assert.equal(await verifySample(vector.receipt,one.pin,"f".repeat(32),NOW,NOW+100),false);
  assert.equal(await verifySample({...vector.receipt,output_tokens:99},one.pin,vector.nonce,NOW,NOW+100),false);
  assert.equal(await verifySample(vector.receipt,one.pin,vector.nonce,NOW,NOW+61_000),false);
  assert.equal(await verifySample({...vector.receipt,extra:"chat plaintext"},one.pin,vector.nonce,NOW,NOW+100),false);
  const wrong = await receipt(one,vector.nonce,NOW,{output_sha256:"b".repeat(64)});
  assert.equal(await verifySample(wrong,one.pin,vector.nonce,NOW,NOW+100),false);
  assert.equal(await verifySample(await receipt(one,vector.nonce,NOW,{input_tokens:999}),one.pin,vector.nonce,NOW,NOW+100),false);
  assert.equal(await verifySample(await receipt(one,vector.nonce,NOW,{output_tokens:65}),one.pin,vector.nonce,NOW,NOW+100),false);
});
test("Pinning is strict and disabled by default, no redirects, duplicates or literal/private hosts",()=>{
  assert.equal(workerPins(undefined).length,0);
  assert.equal(workerPins(cfg).length,2);
  for(const origin of ["http://one.example.com","https://127.0.0.1","https://[::1]","https://foo.local","https://one.example.com/path","https://one.example.com?x=1","https://user@one.example.com","https://one.example.com:443","https://one.example.com:8443"]){
    assert.equal(workerPins(JSON.stringify([{...one.pin,origin}])).length,0,origin);
  }
  assert.equal(workerPins(JSON.stringify([one.pin,one.pin])).length,0);
  assert.equal(workerPins(JSON.stringify([{...one.pin,private:true}])).length,0);
});
test("Real signatures, gateway-observed latency, exploration and degradation, retention and stale exclusion",async()=>{
  const {db,raw}=database(); let now=NOW; const calls:string[]=[]; let corrupt=false;
  const f = (async (url:string, init?:RequestInit) => {
    calls.push(url);
    assert.equal(init?.redirect,"manual");
    assert.deepEqual(Object.keys(init?.headers ?? {}).sort(), url.endsWith("/sample")?["accept","content-type"]:["accept"]);
    const id=url.startsWith(one.pin.origin)?one:two;
    if(url.endsWith("/manifest")) return Response.json(await signedManifest(id,now));
    const b=JSON.parse(String(init?.body));
    assert.deepEqual(Object.keys(b),["nonce"]); assert.match(b.nonce,/^[a-f0-9]{32}$/);
    now+=id===one?120:3000;
    const r=await receipt(id,b.nonce,now,corrupt&&id===one?{output_sha256:"f".repeat(64)}:{});
    return Response.json({receipt:r});
  }) as typeof fetch;
  assert.equal((await probeWorker(db,undefined,f,()=>now)).status,"disabled");
  assert.equal(calls.length,0);
  for(let j=0;j<6;j++){
    assert.equal((await probeWorker(db,cfg,f,()=>now)).status,"passed");
    now+=65_000;
  }
  let state=await workerPool(db,cfg,now);
  assert.equal(state.candidates.length,2);
  assert.equal(state.candidates[0].origin,one.pin.origin);
  assert.equal(state.candidates[0].ready,true);
  assert.equal(state.candidates[1].ready,true);
  assert.equal(state.trainingEnabled,false);
  assert.equal(state.privateStatus,"Unverified — disabled");
  assert.equal(state.candidates[0].nodeHealth,"unverified");
  assert.ok(state.candidates[0].reportedPiecesPerSecond! > 0);
  assert.equal(state.candidates[0].claimedTip,null);
  corrupt=true;
  const failed=await probeWorker(db,cfg,f,()=>now);
  assert.equal(failed.status,"failed");
  now+=65_000;
  state=await workerPool(db,cfg,now);
  assert.equal(state.candidates[0].origin,two.pin.origin);
  assert.equal(state.candidates[1].ready,false);
  assert.equal(state.candidates[1].score,0);
  // Fresh config identity isn't allowed to inherit prior reputation.
  assert.equal((await workerPool(db,JSON.stringify([{...one.pin,model_sha256:"b".repeat(64)}]),now)).candidates[0].samples,0);
  assert.equal((await workerPool(db,cfg,now+86_400_001)).candidates[0].samples,0);
  const columns=raw.prepare("PRAGMA table_info(frozen_worker_sample)").all().map(c=>c.name);
  assert.deepEqual(columns,["worker","nonce","started","finished","passed","latency_ms","reported_pieces","claimed_tip"]);
});
test("Redirect, oversize or wrong pin prevents sample dispatch",async()=>{
  for (const wrong of [new Response(null,{status:302,headers:{location:"https://untrusted.example.com"}}),Response.json({padding:"x".repeat(20_000)}),Response.json(await signedManifest(two,NOW))]){
    const {db}=database(); let calls=0;
    const f=(async()=>{calls++;return wrong;}) as typeof fetch;
    assert.equal((await probeWorker(db,JSON.stringify([one.pin]),f,()=>NOW)).status,"failed");
    assert.equal(calls,1);
  }
});
test("Atomic one-in-flight claim rejects duplicate concurrent probe without sending second request",async()=>{
  const {db}=database(); let release!:()=>void; let entered!:()=>void;
  const gate=new Promise<void>(r=>release=r);
  const inFetch=new Promise<void>(r=>entered=r);
  let calls=0;
  const f=(async()=>{calls++;entered();await gate;return new Response(null,{status:503});}) as typeof fetch;
  const pending=probeWorker(db,cfg,f,()=>NOW);
  await inFetch;
  assert.equal((await probeWorker(db,cfg,f,()=>NOW)).status,"busy");
  release(); assert.equal((await pending).status,"failed");
  assert.equal(calls,1);
});


test("Scheduled public compute stays disabled absent exact owner enable flag",async()=>{
  const {db}=database(); let calls=0;
  const f=(async()=>{calls++;return new Response(null,{status:503});}) as typeof fetch;
  for(const flag of [undefined,"true","YES","no"])assert.equal((await scheduledWorkerProbe(db,cfg,flag,f)).status,"disabled");
  assert.equal(calls,0);
  assert.equal((await scheduledWorkerProbe(db,undefined,"yes",f)).status,"disabled");
  assert.equal(calls,0);
  assert.equal((await scheduledWorkerProbe(db,cfg,"yes",f)).status,"failed");
  assert.equal(calls,1);
});


test("Signed consistent node tip claim is not promoted to verified chain health or training",async()=>{
  const {db}=database(), tip="c".repeat(64); let now=NOW;
  const f=(async(url:string,init?:RequestInit)=>{
    if(url.endsWith("/manifest")){
      const m=await signedManifest(one,now), {signature,...body}=m;
      return Response.json(one.sign({...body,node_tip:tip}));
    }
    const nonce=JSON.parse(String(init?.body)).nonce;
    const r=await receipt(one,nonce,now,{node_tip:tip});
    now+=50;
    return Response.json({receipt:r});
  }) as typeof fetch;
  const c=JSON.stringify([one.pin]);
  assert.equal((await probeWorker(db,c,f,()=>now)).status,"passed");
  const status=await workerPool(db,c,now);
  assert.equal(status.candidates[0].claimedTip,tip);
  assert.equal(status.candidates[0].nodeHealth,"unverified");
  assert.equal(status.trainingEnabled,false);
  assert.equal(status.candidates[0].ready,false);
});
