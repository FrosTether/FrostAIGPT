import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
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
    DINO_ALERT_TO: "+12025550104", DINO_VOICE_MODEL: "grok-4", DINO_GTL_FREE_MENU: menu,
    DINO_SENDERS: "allowed@example.org,+12025550105" };
  raw.prepare("INSERT INTO users(id,public_key,name,status,created) VALUES ('owner','stub','Tester','active',?)").run(now);
  raw.prepare("INSERT INTO sessions VALUES (?,?,?,?)").run(await sha256Hex(session),"owner",now,now+50000);
  const calls: string[] = [], assets = { html: "original landing", js: "", css: "" };
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push(String(init?.body ?? ""));
    if (String(url).includes("twilio.com")) return Response.json({status:"queued"});
    if (String(url).endsWith("/models")) return Response.json({data:[{id:"grok-4"}]});
    return Response.json({choices:[{message:{content:"A & B <Dial>123</Dial>"}}]});
  };
  const run = (path: string, init: RequestInit = {}) => handle(new Request(origin+path, init),env,assets,{now:()=>now,fetchImpl});
  const api = (path: string, data?: unknown) => run("/api/dino/"+path,{headers:{"x-finux":"build",cookie:"fz_session="+session},
    method:data?"POST":"GET", body:data?JSON.stringify(data):undefined});
  const addKey = async () => raw.prepare("INSERT INTO provider_keys VALUES ('owner','xai',?)").run(await seal(vault,"owner","xai",random()));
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
  return {env,api,run,send,ink,twilio,calls,raw,addKey};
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

test("seven imports are atomic and drafts require an explicit action and owner BYO key",async()=>{
  const f=await fixture();
  const rows=Array.from({length:7},(_,i)=>({id:String(i),source:"Grokbot",slot:i+1,text:"Question "+i,alias:"Test alias"}));
  assert.equal((await f.api("import",[rows[0],{...rows[1],slot:8}])).status,422);
  assert.equal((await (await f.api("import",rows)).json()).added,7);
  assert.equal((await (await f.api("import",rows)).json()).added,0);
  assert.equal((await f.api("1/draft",{})).status,503);
  assert.equal(f.calls.length,0);
  await f.addKey();assert.equal((await f.api("1/draft",{})).status,200);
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
  const f=await fixture();await f.addKey();
  const turn=async(path:string,SpeechResult:string)=> (await f.twilio(path,{SpeechResult})).text();
  const first=next(await (await f.twilio(start)).text());
  let xml=await turn(first,menu);assert.match(xml,/Play digits="0"/);assert.match(xml,/AI assistant/);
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
  const f=await fixture();await f.addKey();
  const a=next(await (await f.twilio(start)).text());
  const b=next(await (await f.twilio(a,{SpeechResult:menu})).text());
  assert.match(await (await f.twilio(b,{SpeechResult:"no"})).text(),/Hangup/);
  assert.equal(f.calls.length,0);assert.equal((await (await f.api("inbox")).json()).items.length,0);
});

test("opening hold listens again and a signed hangup clears context and stops callbacks",async()=>{
  const f=await fixture();await f.addKey();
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
  assert.match(xml,/unavailable/);
  xml=await turn(next(xml),"Leave a message");
  assert.match(await turn(next(xml),"Call me back"),/saved/);
  assert.equal(f.calls.length,0);
});
