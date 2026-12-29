import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { team } from "./team.mjs";
import { receiver } from "./relay.mjs";

const question = "Where is the picnic?";
const local = { WAIV_LESSONS: JSON.stringify([{q:question,a:"West park."}]) };
const free = { ...local, GROQ_FREE_API_KEY:"fixture-g", GEMINI_FREE_API_KEY:"fixture-m" };
const review = { ...free, CLAUDE_DAILY_CALLS:"2", CLAUDE_TEAM_KEY:"fixture-a" };
const refuse = () => { throw Error("Unexpected call"); };
function mock() {
  const calls = [];
  const send = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (url.includes("anthropic.com")) return Response.json({content:[{type:"text",text:"Reviewed."}]});
    if (url.includes("googleapis.com")) return Response.json({candidates:[{content:{parts:[{text:"Gemini tip"}]}}]});
    return Response.json({choices:[{message:{content:"Groq tip"}}]});
  };
  return {calls,send};
}
test("existing FrostWAIV classifier answers locally", async () => {
  const {calls,send}=mock(), run=team(review,refuse,send);
  assert.equal(await run("ask",question),"FrostWAIV · West park.");
  assert.match(await run("waiv","unmatched fjord"),/no matching/);
  assert.equal(calls.length,0);
});
test("free routing selects one contributor", async () => {
  const {calls,send}=mock();
  assert.equal(await team(review,refuse,send)("ask","Tell a joke"),"Groq · Groq tip");
  assert.equal(await team({GEMINI_FREE_API_KEY:"fixture-m"},refuse,send)("ask","Hi"),"Gemini · Gemini tip");
  assert.equal(calls.length,2);
});
test("team review is opt-in, uses a single draft and keeps lessons private", async () => {
  const {calls,send}=mock();
  const run=team(review,async cap=>cap===2,send);
  assert.equal(await run("team",question),"Claude · Reviewed.");
  assert.equal(calls.length,2);
  assert.match(JSON.stringify(calls[1]),/Groq tip/);
  assert.doesNotMatch(JSON.stringify(calls),/West park/);
});
test("only the matching lesson can be explicitly shared", async () => {
  const {calls,send}=mock();
  await team({...review,SHARE_MATCH_WITH_CLAUDE:"yes"},async()=>true,send)("team",question);
  assert.match(JSON.stringify(calls[1]),/West park/);
  assert.doesNotMatch(JSON.stringify(calls[0]),/West park/);
});
test("missing or exhausted cap keeps Claude off", async () => {
  const {calls,send}=mock();
  for(const config of [free,review,{...review,CLAUDE_DAILY_CALLS:"0"}]){
    assert.match(await team(config,async()=>false,send)("team",question),/Claude review unavailable/);
  }
  assert.equal(calls.length,3);
  assert.ok(calls.every(c=>c.url.includes("api.groq.com")));
});
test("no retry, no paid fallback or upstream errors for /ask", async () => {
  let calls=0;
  const run=team(review,refuse,async()=>{calls++;return new Response("private error",{status:429})});
  assert.match(await run("ask","test failure"),/^Free assistant unavailable/);
  assert.equal(calls,1);
});
test("likely credentials stay local", async()=>{
  const {calls,send}=mock();
  assert.match(await team(review,refuse,send)("team","password 12345678"),/Kept local/);
  assert.equal(calls.length,0);
});

function fixture(changes={}) {
  const env={INKBOX_THREAD:"thread",OWNER_E164:"+15555550100",INKBOX_ASSIGNMENT:"link",
    INKBOX_ID:"agent",INKBOX_SIGNING_KEY:"fixture",REPLIES_ENABLED:"yes",...changes.env};
  const row={id:"m",conversationId:"thread",assignmentId:"link",remoteNumber:env.OWNER_E164,
    isGroup:false,isBlocked:false,direction:"inbound",content:"/team hello",createdAt:new Date(),messageType:"message",...changes.row};
  const sent=[],claimed=new Set(); let reads=0, answers=0;
  const identity={id:"agent",getIMessageConversation:async()=>({id:"thread",assignmentId:"link",
    assignmentStatus:"active",remoteNumber:env.OWNER_E164,isGroup:false,...changes.thread}),
    listIMessages:async()=>[++reads>1 && changes.supersede?{...row,id:"new"}:row],
    sendIMessage:async message=>sent.push(message)};
  const receive=receiver({env,identity,claim:async id=>!claimed.has(id)&&!!claimed.add(id),
    answer:async(mode,q)=>{answers++;return mode+" "+q}});
  const payload=Buffer.from(JSON.stringify({event_type:"imessage.received",timestamp:new Date(),
    data:{message:{id:"m",assignment_id:"link",conversation_id:"thread",remote_number:env.OWNER_E164,direction:"inbound",...changes.message}}}));
  const stamp=String(Math.floor(Date.now()/1000));
  const sig=createHmac("sha256","fixture").update("r."+stamp+".").update(payload).digest("hex");
  const deliver=(signature=sig)=>receive(payload,{"x-inkbox-request-id":"r","x-inkbox-timestamp":stamp,"x-inkbox-signature":"sha256="+signature});
  return {deliver,sent,answers:()=>answers};
}
test("invalid signature never reaches the model",async()=>{
  const f=fixture(); assert.equal(await f.deliver("bad"),403);assert.equal(f.answers(),0);
});
test("concurrent duplicates produce one answer and one scoped send",async()=>{
  const f=fixture(); await Promise.all([f.deliver(),f.deliver()]);
  assert.deepEqual(f.sent,[{conversationId:"thread",text:"team hello",idempotencyKey:"waiv-m"}]);
  assert.equal(f.answers(),1);
});
test("ignore unrelated, inactive, blocked, stale or unapproved texts",async()=>{
  for(const opts of [{env:{REPLIES_ENABLED:"no"}},{message:{is_group:true}},{row:{isGroup:true}},
    {row:{isBlocked:true}},{row:{content:"Hello"}},{row:{content:"STOP"}},{thread:{assignmentStatus:"released"}},
    {row:{remoteNumber:"+15555550101"}},{row:{direction:"outbound"}},{row:{createdAt:new Date(0)}},
    {message:{conversation_id:"other"}},{message:{assignment_id:"old"}}]){
    const f=fixture(opts);await f.deliver();assert.equal(f.answers(),0);assert.equal(f.sent.length,0);
  }
});
test("new activity suppresses a stale reply",async()=>{
  const f=fixture({supersede:true});await f.deliver();assert.equal(f.answers(),1);assert.equal(f.sent.length,0);
});

test("Postgres receipts and daily allowance survive concurrency and restart",async () => {
  const {PGlite}=await import("@electric-sql/pglite");
  const {ledger}=await import("./relay.mjs");
  const db=new PGlite();
  try {
    const a=await ledger(db);
    const race=async fn=>(await Promise.all(Array.from({length:12},fn))).filter(Boolean).length;
    assert.equal(await race(()=>a.reserve(2)),2);
    assert.equal(await race(()=>a.claim("message-1")),1);
    const b=await ledger(db);
    assert.equal(await b.claim("message-1"),false);
    assert.equal(await b.reserve(2),false);
  } finally {await db.close();}
});
