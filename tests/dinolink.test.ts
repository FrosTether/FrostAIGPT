import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, generateKeyPairSync, sign } from "node:crypto";
import { database } from "./database.ts";
import { handle, type Env } from "../src/app.ts";
import { sha256Hex } from "../lib/access.ts";
import { seal } from "../lib/vault.ts";
import { freeDigit } from "../lib/dino-voice.ts";

const origin = "https://dinolink.finux.tech";
const menu = "This is a free call. To accept this call press zero.";
const now = Date.now();
const random = () => randomBytes(32).toString("hex");
async function fixture() {
  const { raw, db } = database();
  const session = random(), vault = random(), token = random(), bridge = random(), signing = random();
  const env: Env = { DB: db, OWNER_USER_IDS: "owner", FINUX_VAULT: vault, DINO_BRIDGE_TOKEN: bridge,
    DINO_INKBOX_SIGNING_KEY: "whsec_" + signing, DINO_TWILIO_TOKEN: token, DINO_TWILIO_SID: "AC"+"a".repeat(32),
    DINO_LINE: "+12025550101", DINO_GTL_FROM: "+12025550102", DINO_VOICE_LINE: "+12025550103",
    DINO_ALERT_TO: "+12025550104", DINO_VOICE_MODEL: "local", DINO_GTL_FREE_MENU: menu,
    DINO_SENDERS: "allowed@example.org,+12025550105" };
  raw.prepare("INSERT INTO users(id,public_key,name,status,created) VALUES ('owner','stub','Tester','active',?)").run(now);
  raw.prepare("INSERT INTO sessions VALUES (?,?,?,?)").run(await sha256Hex(session),"owner",now,now+50000);
  const calls: string[] = [], assets = { html: "original landing", js: "", css: "" };
  const urls: string[] = [];
  let limited = false;
  const fetchImpl: typeof fetch = async (url, init) => {
    urls.push(String(url));
    calls.push(String(init?.body ?? ""));
    if (String(url).startsWith("https://api.telnyx.com/v2/phone_numbers?")) {
      assert.equal(init?.method,"GET"); assert.equal(init?.redirect,"error");
      assert.equal(new URL(String(url)).searchParams.get("filter[phone_number]"),env.DINO_TELNYX_LINE);
      assert.equal(new Headers(init?.headers).get("authorization"),"Bearer "+env.TELNYX_API_KEY);
      return Response.json({data:[{phone_number:env.DINO_TELNYX_LINE,status:"active",connection_id:"c",messaging_profile_id:"m"},{phone_number:"+12025550199", status:"active"}]});
    }
    if (String(url).includes("twilio.com")) return Response.json({status:"queued"});
    if (limited) return new Response("private upstream error",{status:429});
    return Response.json({choices:[{message:{content:"A & B <Dial>123</Dial>"}}]});
  };
  const run = (path: string, init: RequestInit = {}) => handle(new Request(origin+path, init),env,assets,{now:()=>now,fetchImpl});
  const api = (path: string, data?: unknown) => run("/api/dino/"+path,{headers:{"x-finux":"build",cookie:"fz_session="+session},
    method:data?"POST":"GET", body:data?JSON.stringify(data):undefined});
  const enableGroq = () => {
    env.DINO_GROQ_ENABLED="yes";
    env.DINO_GROQ_FREE_API_KEY=random();
    env.DINO_VOICE_MODEL="groq";
  };
  const addLegacyKey = async () => raw.prepare("INSERT INTO provider_keys VALUES ('owner','xai',?)").run(await seal(vault,"owner","xai",random()));
  const send = (id: string, auth=bridge) => run("/api/dino/in/bridge",{method:"POST",headers:{authorization:"Bearer "+auth},
    body:JSON.stringify({id,source:"Grokbot",slot:3,text:"private example"})});
  const ink = (payload: unknown, at = now) => {
    const body = JSON.stringify(payload), ts = String(Math.floor(at/1000));
    const sig = createHmac("sha256", signing).update("rid."+ts+"."+body).digest("hex");
    return run("/api/dino/in/inkbox",{method:"POST",body,headers:{"x-inkbox-request-id":"rid","x-inkbox-timestamp":ts,"x-inkbox-signature":"sha256="+sig}});
  };
  const twilio = (path: string, extra: Record<string,string>={}, key=token) => {
    const form = new URLSearchParams({AccountSid:env.DINO_TWILIO_SID!,From:env.DINO_GTL_FROM!,To:env.DINO_VOICE_LINE!,
      CallSid:"CA"+"1".repeat(32),Direction:"inbound",Confidence:"0.987",...extra});
    const signed = origin+path+[...form.keys()].sort().map(k=>k+form.get(k)).join("");
    const sig = createHmac("sha1",key).update(signed).digest("base64");
    return run(path,{method:"POST",body:form,headers:{"x-twilio-signature":sig}});
  };
  return {env,api,run,send,ink,twilio,calls,raw,urls,enableGroq,addLegacyKey,limit:()=>{limited=true}};
}

test("public shell and original home disclose nothing, multiple owners require explicit routing",async()=>{
  const f=await fixture();
  assert.equal(await (await f.run("/")).text(),"original landing");
  const page=await (await f.run("/frostbox")).text();
  assert.match(page,/Private inbox/);
  assert.ok(!page.includes(f.env.DINO_GTL_FROM!));
  assert.equal((await f.run("/api/dino/inbox",{headers:{"x-finux":"build"}})).status,401);
  f.env.OWNER_USER_IDS="owner,other";
  assert.equal((await f.api("inbox")).status,403);
  assert.equal((await f.send("one")).status,403);
  f.env.DINO_OWNER_ID="other";
  assert.equal((await f.api("inbox")).status,403);
});

test("bridge authentication, vault, deduplication and permanent clearing",async()=>{
  const f=await fixture();
  assert.equal((await f.send("one","bad")).status,403);
  for(let i=0;i<2;i++)assert.equal((await f.send("one")).status,200);
  assert.equal(f.calls.length,0);
  assert.ok(!JSON.stringify(f.raw.prepare("SELECT * FROM dino_inbox").all()).includes("private example"));
  const rows=await (await f.api("inbox")).json();
  assert.equal(rows.items.length,1);
  assert.equal(rows.items[0].text,"private example");
  await f.api("1/done",{});assert.equal((await (await f.api("inbox?done=1")).json()).items.length,1);
  await f.api("1/restore",{});await f.api("1/clear",{});await f.send("one");
  assert.equal((await (await f.api("inbox")).json()).items.length,0);
});

test("seven imports are atomic and a remote draft requires explicit consent after a miss",async()=>{
  const f=await fixture();
  const rows=Array.from({length:7},(_,i)=>({id:String(i),source:"Grokbot",slot:i+1,text:"Question "+i,alias:"Test alias"}));
  assert.equal((await f.api("import",[rows[0],{...rows[1],slot:8}])).status,422);
  assert.equal((await (await f.api("import",rows)).json()).added,7);
  assert.equal((await (await f.api("import",rows)).json()).added,0);
  await f.addLegacyKey();
  f.env.GROQ_API_KEY=random();
  f.env.DINO_GROQ_FREE_API_KEY=random();
  assert.equal((await (await f.api("1/draft",{allowGroq:true})).json()).canAskGroq,false);
  f.enableGroq();
  assert.equal((await (await f.api("1/draft",{})).json()).canAskGroq,true);
  assert.equal(f.calls.length,0);
  assert.equal((await (await f.api("1/draft",{allowGroq:true})).json()).provider,"Groq");
  assert.deepEqual(f.urls,["https://api.groq.com/openai/v1/chat/completions"]);
  assert.equal(JSON.parse(f.calls[0]).model,"openai/gpt-oss-20b");
  assert.match(f.calls.at(-1)!,/Question 0/);assert.doesNotMatch(f.calls.at(-1)!,/Test alias|Question 1/);
});

test("Inkbox verifies freshness and sender, only sends a generic opt-in alert once",async()=>{
  const f=await fixture();f.env.DINO_ALERTS="enabled";
  const msg={id:"evt",event_type:"message.received",data:{message:{from_address:"allowed@example.org",body:"secret note"}}};
  assert.equal((await f.ink(msg,now-500000)).status,403);
  assert.equal((await f.ink({...msg,data:{message:{from_address:"other@example.org"}}})).status,403);
  for(const id of ["evt","evt","second"])assert.equal((await f.ink({...msg,id})).status,200);
  assert.equal(f.calls.length,1);assert.doesNotMatch(f.calls[0],/secret|example.org/);
  assert.equal(new URLSearchParams(f.calls[0]).get("To"),f.env.DINO_ALERT_TO);
  assert.equal((await f.ink({id:"im",event_type:"imessage.received",data:{message:{sender_number:"+12025550105",content:"hello"}}})).status,200);
});

test("Twilio SMS only from the approved sender on the configured line, no reply",async()=>{
  const f=await fixture(),path="/api/dino/in/sms";
  const msg={To:f.env.DINO_LINE!,From:"+12025550105",Body:"hello",MessageSid:"SM1"};
  assert.equal((await f.twilio(path,msg,"bad")).status,403);
  assert.equal((await f.twilio(path,{...msg,From:"+12025550109"})).status,403);
  assert.equal(await (await f.twilio(path,msg)).text(),"<Response/>");
  assert.equal((await (await f.api("inbox")).json()).items[0].text,"hello");
  assert.equal(f.calls.length,0);
});

const start="/api/dino/voice/incoming";
function next(xml:string) {const link=xml.match(/action="([^"]+)"/);assert.ok(link,xml);return link[1]}
test("no digits for ambiguous menus, charges, missing config, unknown lines, or low confidence",async()=>{
  for(const phrase of ["accept charges press zero","to accept this call press 1","this is a free call to accept this call press 0 or 9",""]){
    assert.equal(freeDigit(phrase,phrase),null);
  }
  const f=await fixture();
  assert.equal((await f.twilio(start,{},"bad")).status,403);
  assert.equal((await f.twilio(start,{From:"+12025550109"})).status,403);
  const first=await (await f.twilio(start)).text();assert.doesNotMatch(first,/Play|Say/);
  assert.match(await (await f.twilio(next(first),{SpeechResult:menu,Confidence:"0.2"})).text(),/Hangup/);
  f.env.DINO_GTL_FREE_MENU=undefined;
  assert.match(await (await f.twilio(start)).text(),/Reject/);
});

test("one acceptance, AI consent, hold, bounded conversation, escaped speech, explicit message",async()=>{
  const f=await fixture();f.enableGroq();
  const turn=async(path:string,SpeechResult:string)=> (await f.twilio(path,{SpeechResult})).text();
  const first=next(await (await f.twilio(start)).text());
  let xml=await turn(first,menu);assert.match(xml,/Play digits="0"/);assert.match(xml,/AI assistant/);assert.match(xml,/Groq/);
  assert.doesNotMatch(await turn(first,menu),/Play/);
  xml=await turn(next(xml),"Yes.");xml=await turn(next(xml),"Hold on");
  assert.match(xml,/Pause length="5"/);assert.equal(f.calls.length,0);
  xml=await turn(next(xml),"How do I start saving?");assert.match(xml,/&lt;Dial&gt;/);assert.doesNotMatch(xml,/<Dial>/);
  xml=await turn(next(xml),"What about next week?");assert.match(f.calls[1],/start saving/);
  xml=await turn(next(xml),"Leave a message");
  xml=await turn(next(xml),"Please check the calendar.");assert.match(xml,/saved your message/);
  const items=(await (await f.api("inbox")).json()).items;
  assert.equal(items.length,1);assert.equal(items[0].text,"Please check the calendar.");
  assert.equal(f.calls.length,2);
});

test("declining consent makes no model call and stores no message",async()=>{
  const f=await fixture();f.enableGroq();
  const a=next(await (await f.twilio(start)).text());
  const b=next(await (await f.twilio(a,{SpeechResult:menu})).text());
  assert.match(await (await f.twilio(b,{SpeechResult:"no"})).text(),/Hangup/);
  assert.equal(f.calls.length,0);assert.equal((await (await f.api("inbox")).json()).items.length,0);
});

test("opening hold listens again and a signed hangup clears context and stops callbacks",async()=>{
  const f=await fixture();f.enableGroq();
  const turn=async(path:string,SpeechResult:string)=>(await f.twilio(path,{SpeechResult})).text();
  let xml=await turn(next(await (await f.twilio(start)).text()),"Please hold.");
  assert.doesNotMatch(xml,/Play|Say/);
  xml=await turn(next(xml),menu);
  xml=await turn(next(xml),"yes");
  xml=await turn(next(xml),"Tell me a story");
  assert.ok(f.raw.prepare("SELECT context FROM dino_calls").get()?.context);
  assert.equal((await f.twilio("/api/dino/voice/status",{CallStatus:"completed"})).status,204);
  assert.equal(f.raw.prepare("SELECT context FROM dino_calls").get()?.context,null);
  assert.match(await turn(next(xml),"more"),/Hangup/);
  assert.equal(f.calls.length,1);
});

test("separate personal line caller hears DINO directly and can leave a note without an AI key",async()=>{
  const f=await fixture();f.env.DINO_DIRECT_FROM="+12025550105";
  const turn=async(path:string,SpeechResult="")=>(await f.twilio(path,{From:f.env.DINO_DIRECT_FROM!,SpeechResult})).text();
  let xml=await turn(start);assert.match(xml,/AI assistant/);assert.doesNotMatch(xml,/Play/);
  xml=await turn(next(xml),"Yes");
  xml=await turn(next(xml),"Hello");
  assert.match(xml,/What’s on your mind\?<\/Say>/);
  xml=await turn(next(xml),"Why are clouds white?");
  assert.match(xml,/don't have a lesson/);
  xml=await turn(next(xml),"Leave a message");
  assert.match(await turn(next(xml),"Call me back"),/saved/);
  assert.equal(f.calls.length,0);
});

test("starter lessons work without setup and the uploaded pack wins over remote requests",async()=>{
  const f=await fixture();
  const rows=["Who are you?","Where is the picnic?"].map((text,i)=>({id:String(i),text,source:"Personal"}));
  await f.api("import",rows);
  const starter=await (await f.api("1/draft",{})).json();
  assert.equal(starter.provider,"FrostWAIV");
  assert.match(starter.text,/DINO/);
  const pack=[{q:rows[1].text,a:"By the red pavilion."}];
  f.raw.prepare("INSERT INTO waiv_pack VALUES (1,?,1,?,?,?)").run(JSON.stringify(pack),random(),now,"owner");
  f.enableGroq();
  const result=await (await f.api("2/draft",{allowGroq:true})).json();
  assert.equal(result.text,pack[0].a);
  assert.equal(f.calls.length,0);
  const script=await (await f.run("/dino.js")).text();
  assert.doesNotThrow(()=>new Function(script));
  assert.match(script,/allowGroq:true/);
});

test("a Groq quota response causes no retry, billing fallback or upstream disclosure",async()=>{
  const f=await fixture();f.enableGroq();f.limit();
  await f.send("quota");
  const r=await f.api("1/draft",{allowGroq:true});
  assert.equal(r.status,503);
  assert.doesNotMatch(await r.text(),/private upstream/);
  assert.deepEqual(f.urls,["https://api.groq.com/openai/v1/chat/completions"]);
});

test("legacy voice settings and local consent cannot switch to Groq mid-call",async()=>{
  const f=await fixture();await f.addLegacyKey();f.env.DINO_VOICE_MODEL="grok-4";
  const turn=async(xml:string,SpeechResult:string)=>(await f.twilio(next(xml),{SpeechResult})).text();
  let xml=await turn(await (await f.twilio(start)).text(),menu);
  assert.match(xml,/local lessons/);assert.doesNotMatch(xml,/Groq/);
  f.enableGroq();
  xml=await turn(xml,"yes");
  xml=await turn(xml,"Who are you?");
  assert.match(xml,/DINO/);
  xml=await turn(xml,"Why are clouds white?");
  assert.match(xml,/don't have a lesson/);
  assert.equal(f.calls.length,0);
});

test("local voice turns stay local on later Groq requests",async()=>{
  const f=await fixture();f.enableGroq();
  const turn=async(xml:string,SpeechResult:string)=>(await f.twilio(next(xml),{SpeechResult})).text();
  let xml=await turn(await (await f.twilio(start)).text(),menu);
  xml=await turn(xml,"yes");
  xml=await turn(xml,"How do I make a study plan?");
  assert.match(xml,/one goal/);
  assert.equal(f.calls.length,0);
  xml=await turn(xml,"Why are clouds white?");
  assert.deepEqual(f.urls,["https://api.groq.com/openai/v1/chat/completions"]);
  assert.doesNotMatch(f.calls[0],/study plan|one goal/);
  assert.match(f.calls[0],/clouds/);
});

test("site lessons require separate permission for voice playback",async()=>{
  for(const share of [false,true]){
    const f=await fixture();
    if(share) f.env.DINO_VOICE_SHARE_LESSONS="yes";
    const pack=[{q:"Where is the library?",a:"By the east gate."}];
    f.raw.prepare("INSERT INTO waiv_pack VALUES (1,?,1,?,?,?)").run(JSON.stringify(pack),random(),now,"owner");
    const turn=async(xml:string,SpeechResult:string)=>(await f.twilio(next(xml),{SpeechResult})).text();
    let xml=await turn(await (await f.twilio(start)).text(),menu);
    xml=await turn(xml,"yes");
    xml=await turn(xml,pack[0].q);
    assert.equal(xml.includes(pack[0].a),share);
    assert.equal(f.calls.length,0);
  }
});


test("Telnyx signed SMS is allowlisted, freshness checked, deduped and encrypted; never sends a reply",async()=>{
  const f=await fixture();f.env.DINO_ALERTS="enabled";
  const keys=generateKeyPairSync("ed25519");
  f.env.DINO_TELNYX_PUBLIC_KEY=keys.publicKey.export({type:"spki",format:"der"}).subarray(-32).toString("base64");
  f.env.DINO_TELNYX_LINE="+12025550110";
  f.env.DINO_TELNYX_SENDERS="+12025550105";
  const payload={id:"dd76e3d2-343b-4ff1-924f-2427fba7ecd0", direction:"inbound", type:"SMS",
    from:{phone_number:"+12025550105"},to:[{phone_number:f.env.DINO_TELNYX_LINE}],text:"a private Telnyx note"};
  const send=(p:unknown,at=now,tamper=false,event_type="message.received",eventId="evt")=>{
    const body=JSON.stringify({data:{id:eventId,event_type,payload:p}}),ts=String(Math.floor(at/1000));
    const sig=sign(null,Buffer.from(ts+"|"+body),keys.privateKey).toString("base64");
    return f.run("/api/dino/in/telnyx",{method:"POST",body:tamper?body+" ":body,
      headers:{"content-type":"application/json","telnyx-timestamp":ts,"telnyx-signature-ed25519":sig}});
  };
  assert.equal((await send(payload,now-301000)).status,403);
  assert.equal((await send(payload,now,true)).status,403);
  assert.equal((await send({...payload,from:{phone_number:"+12025550199"}})).status,403);
  assert.equal((await send({...payload,to:[{phone_number:"+12025550111"}]})).status,403);
  assert.equal((await send({...payload,direction:"outbound"})).status,403);
  assert.equal((await send({...payload,type:"MMS"})).status,403);
  assert.equal((await send({...payload,media:[{url:"https://example.invalid"}]})).status,403);
  assert.equal((await send(payload,now,false,"message.finalized")).status,200);
  assert.equal((await send(payload)).status,200);
  assert.equal((await send(payload,now,false,"message.received","different")).status,200);
  const inbox=await (await f.api("inbox")).json();
  assert.equal(inbox.channels.telnyx,true);
  assert.deepEqual(inbox.items.map((x:{source:string,text:string})=>[x.source,x.text]),[["Telnyx SMS",payload.text]]);
  assert.ok(!JSON.stringify(f.raw.prepare("SELECT * FROM dino_inbox").all()).includes(payload.text));
  assert.equal(f.calls.length,0);
});

test("Telnyx status uses the server secret only on an exact-number read, returns no account records",async()=>{
  const f=await fixture();
  assert.equal((await f.run("/api/dino/telnyx/status",{headers:{"x-finux":"build"}})).status,401);
  const absent=await (await f.api("telnyx/status")).json();assert.equal(absent.configured,false);assert.equal(f.calls.length,0);
  f.env.TELNYX_API_KEY=random();f.env.DINO_TELNYX_LINE="+12025550110";
  const r=await f.api("telnyx/status"),body=await r.text();
  assert.equal(r.status,200);
  assert.deepEqual(JSON.parse(body),{configured:true,owned:true,active:true,voiceAssigned:true,messagingAssigned:true,webhookConfigured:false});
  assert.equal(f.urls.length,1);assert.doesNotMatch(body,/120255501|connection_id|messaging_profile_id/);
  assert.ok(!body.includes(f.env.TELNYX_API_KEY));
  assert.equal((await f.api("telnyx/status?number=+12025550199")).status,405);
  assert.equal(f.urls.length,1);
});
