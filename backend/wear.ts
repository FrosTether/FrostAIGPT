/** Frost.it Wear bridge — narrow, opt-in authorization for private ask/history only.
 * Mount with the existing authenticated user lookup and billing-aware Finux tool.
 * No browser-session tokens, sound keys, wallet keys, provider keys or admin access.
 */
type Result = { meta: { changes: number } };
type Statement = { first<T=unknown>():Promise<T|null>; run():Promise<Result>; all<T=unknown>():Promise<{results:T[]}> };
type DB = { prepare(sql:string):{bind(...args:unknown[]):Statement} };
type WearUser = {id:string;name:string;status:string};
type ToolAnswer = {content:{type:string;text?:string}[];isError?:boolean};
export type WearConfig = {
  db:DB; now:number;
  currentUser(req:Request):Promise<WearUser|null>;
  siteAccess(userId:string):Promise<boolean>;
  ask(user:WearUser,question:string,ai:string,requestId:string):Promise<ToolAnswer>;
  recent(user:WearUser,limit:number):Promise<ToolAnswer>;
};
type Pair = {device_hash:string;pair_expires:number;user_id:string|null;expires:number|null;revoked:number|null};
const MINUTE=60_000, DAY=86_400_000;
const HEX=/^[a-f0-9]{64}$/;
const CODE=/^[A-Z2-9]{8}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const AI=["auto","claude","gpt","grok","gemini","muse","team"];
const BASE_HEADERS={"cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer","x-frame-options":"DENY"};
const resp=(status:number,value:unknown)=>new Response(JSON.stringify(value),{status,headers:{...BASE_HEADERS,"content-type":"application/json; charset=utf-8"}});
const fail=(status:number,error:string)=>resp(status,{error});
const hash=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,"0")).join("");
function randomCode(){
  const alphabet="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>alphabet[b&31]).join("");
}
async function read(req:Request):Promise<Record<string,unknown>|null>{
  if(!req.headers.get("content-type")?.toLowerCase().startsWith("application/json"))return null;
  const length=Number(req.headers.get("content-length")??"0");
  if(length>20000)return null;
  const reader=req.body?.getReader();if(!reader)return null;
  const chunks:Uint8Array[]=[];let count=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;if(count>20000){await reader.cancel();return null;}chunks.push(value);}
    const buf=new Uint8Array(count);let offset=0;for(const c of chunks){buf.set(c,offset);offset+=c.length;}
    const decoded=JSON.parse(new TextDecoder().decode(buf));
    return decoded&&typeof decoded==="object"&&!Array.isArray(decoded)?decoded:null;
  }catch{return null;}
}
const textOf=(r:ToolAnswer)=>r.content.filter(c=>c.type==="text").map(c=>c.text??"").join("\n\n").slice(0,60000) || "Frost.it returned no answer.";
const pairPage=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pair Finux Wrist</title><link rel="stylesheet" href="/wear.css"><main><h1>Finux Wrist</h1><p>Connect your watch to your existing Frost.it account. This permits private coding questions and recent answer history. It does not grant repository write, billing, administration, or wallet access.</p><p><a href="/">Sign in to Frost.it first</a>, then return here. Use the code shown on your watch. Pair only a device that you personally control.</p><form id="pair"><label for="code">Watch code</label><input id="code" maxlength="8" minlength="8" required autocomplete="off" autocapitalize="characters" spellcheck="false"><button>Authorize this watch</button></form><p id="result" role="status"></p><hr><button id="revoke">Revoke all my watch grants</button><p>Existing browser sign-ins are unaffected.</p></main><script src="/wear.js"></script></html>`;
const pairCSS=`html{color-scheme:dark}body{background:#081116;color:#eaf6f5;font:16px system-ui;margin:0}main{max-width:540px;margin:auto;padding:35px 20px}p{line-height:1.55;color:#b3ccce}a{color:#68e5dd}h1{font-size:36px;letter-spacing:-.04em}label{display:block;margin:12px 0;color:#d9efef}input{font:22px system-ui;letter-spacing:.3em;text-transform:uppercase;width:min(100%,320px);padding:12px;background:#15252d;border:1px solid #47636b;border-radius:10px;color:#fff}button{display:block;margin:14px 0;padding:13px 16px;background:#68e5dd;color:#082725;border:0;border-radius:9px;font:700 15px system-ui;cursor:pointer}button:disabled{opacity:.5}hr{border:0;border-top:1px solid #29464d;margin:28px 0}#revoke{background:#1b3038;color:#fff}`;
const pairJS=`"use strict";const out=document.getElementById("result");async function send(path,data){const r=await fetch("/api/wear/"+path,{method:"POST",headers:{"content-type":"application/json","X-Finux":"build"},body:JSON.stringify(data)});const j=await r.json();if(!r.ok)throw Error(j.error||"Request failed.");return j;}document.getElementById("pair").addEventListener("submit",async e=>{e.preventDefault();const code=document.getElementById("code").value.trim().toUpperCase();if(!confirm("Authorize the watch showing code "+code+" to ask Frost.it using your account?"))return;try{await send("approve",{code});out.textContent="Approved. Return to your watch and tap I approved · connect.";}catch(e){out.textContent=e.message;}});document.getElementById("revoke").onclick=async()=>{if(!confirm("Revoke all watches paired to your account?"))return;try{await send("revoke-all",{});out.textContent="All watch grants revoked.";}catch(e){out.textContent=e.message;}};`;
async function pairFor(req:Request,c:WearConfig):Promise<Pair|null>{
  const raw=req.headers.get("authorization")??"";
  if(!raw.startsWith("Bearer ")||!HEX.test(raw.slice(7)))return null;
  return c.db.prepare("SELECT device_hash,pair_expires,user_id,expires,revoked FROM wear_pairings WHERE device_hash=?").bind(await hash(raw.slice(7))).first<Pair>();
}
async function pairedUser(p:Pair|null,c:WearConfig):Promise<WearUser|null>{
  if(!p?.user_id||p.revoked!==null||!p.expires||p.expires<=c.now||!(await c.siteAccess(p.user_id)))return null;
  return c.db.prepare("SELECT id,name,status FROM users WHERE id=?").bind(p.user_id).first<WearUser>();
}
export async function handleWear(req:Request,c:WearConfig):Promise<Response|null>{
 const url=new URL(req.url),path=url.pathname;
 if(!["/wear","/wear.js","/wear.css"].includes(path)&&!path.startsWith("/api/wear/"))return null;
 if(url.protocol!=="https:")return fail(400,"HTTPS required.");
 if(req.method==="GET"&&["/wear","/wear.js","/wear.css"].includes(path)){
   const content=path==="/wear"?pairPage:path==="/wear.js"?pairJS:pairCSS;
   const type=path==="/wear"?"text/html":path==="/wear.js"?"text/javascript":"text/css";
   return new Response(content,{headers:{...BASE_HEADERS,"content-type":type+"; charset=utf-8","content-security-policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"}});
 }
 if(req.method!=="POST")return fail(405,"Use POST.");
 const b=await read(req);if(!b)return fail(400,"Valid bounded JSON required.");
 const {db,now}=c;
 // Only browser-authenticated, same-origin explicit approvals may bind a device.
 if(path==="/api/wear/approve"||path==="/api/wear/revoke-all"){
   if(req.headers.get("origin")!==url.origin||req.headers.get("x-finux")!=="build")return fail(403,"Approve from Frost.it.");
   const user=await c.currentUser(req);if(!user)return fail(401,"Sign in to Frost.it first, then return here.");
   if(path.endsWith("revoke-all")){
     await db.prepare("UPDATE wear_pairings SET revoked=? WHERE user_id=? AND revoked IS NULL").bind(now,user.id).run();
     return resp(200,{ok:true});
   }
   if(!(await c.siteAccess(user.id)))return fail(403,"Account access is required.");
   if(typeof b.code!=="string"||!CODE.test(b.code))return fail(400,"Enter the eight-character code shown on your watch.");
   // Rate-limit approval guesses per account; global pending requests are capped on start.
   await db.prepare("DELETE FROM wear_attempts WHERE created<?").bind(now-10*MINUTE).run();
   const allowed=await db.prepare("INSERT INTO wear_attempts(user_id,created) SELECT ?,? WHERE (SELECT COUNT(*) FROM wear_attempts WHERE user_id=? AND created>=?)<10")
       .bind(user.id,now,user.id,now-5*MINUTE).run();
   if(!allowed.meta.changes)return fail(429,"Too many attempts. Wait five minutes.");
   const result=await db.prepare("UPDATE wear_pairings SET user_id=?,approved_at=?,expires=? WHERE code_hash=? AND user_id IS NULL AND revoked IS NULL AND pair_expires>?")
     .bind(user.id,now,now+30*DAY,await hash(b.code),now).run();
   return result.meta.changes===1?resp(200,{ok:true}):fail(400,"Code expired or already used. Generate another on the watch.");
 }
 if(req.headers.get("x-finux-wear")!=="1")return fail(403,"Wear client required.");
 if(path==="/api/wear/start"){
   if(typeof b.deviceHash!=="string"||!HEX.test(b.deviceHash))return fail(400,"Invalid device commitment.");
   await db.prepare("DELETE FROM wear_pairings WHERE (user_id IS NULL AND pair_expires<?) OR (expires IS NOT NULL AND expires<?)").bind(now,now-30*DAY).run();
   // Expired request cache cannot be reached by active watch grants after 30 days.
   await db.prepare("DELETE FROM wear_requests WHERE created<?").bind(now-31*DAY).run();
   const code=randomCode();
   const r=await db.prepare("INSERT OR IGNORE INTO wear_pairings(device_hash,code_hash,created,pair_expires) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM wear_pairings WHERE user_id IS NULL AND pair_expires>?)<1000")
     .bind(b.deviceHash,await hash(code),now,now+5*MINUTE,now).run();
   return r.meta.changes===1?resp(201,{code,expires:now+5*MINUTE}):fail(429,"Pairing unavailable. Wait and retry with a new code.");
 }
 const p=await pairFor(req,c);
 if(path==="/api/wear/status"){
   if(!p||p.revoked!==null)return fail(401,"Pairing expired or revoked.");
   if(!p.user_id&&p.pair_expires>now)return resp(200,{status:"pending"});
   const u=await pairedUser(p,c);
   return u?resp(200,{status:"approved",expires:p.expires}):fail(401,"Pairing expired or revoked.");
 }
 if(!p)return fail(401,"Pair your watch first.");
 const u=await pairedUser(p,c);
 if(!u)return fail(401,"Watch grant expired or revoked.");
 if(path==="/api/wear/revoke"){
   await db.prepare("UPDATE wear_pairings SET revoked=? WHERE device_hash=? AND user_id=?").bind(now,p.device_hash,u.id).run();
   return resp(200,{ok:true});
 }
 if(path==="/api/wear/recent"){
   const limit=typeof b.limit==="number"?Math.max(1,Math.min(5,Math.trunc(b.limit))):3;
   return resp(200,{answer:textOf(await c.recent(u,limit))});
 }
 if(path!=="/api/wear/ask")return fail(404,"Not found.");
 if(typeof b.question!=="string"||b.question.trim().length<1||b.question.length>5000||typeof b.ai!=="string"||!AI.includes(b.ai)||typeof b.requestId!=="string"||!UUID.test(b.requestId))return fail(400,"Invalid coding prompt.");
 const qHash=await hash(JSON.stringify([u.id,b.ai,b.question]));
 const insert=await db.prepare("INSERT OR IGNORE INTO wear_requests(device_hash,request_id,question_hash,status,created) VALUES (?,?,?,'working',?)")
   .bind(p.device_hash,b.requestId,qHash,now).run();
 if(!insert.meta.changes){
   const previous=await db.prepare("SELECT question_hash,status,answer FROM wear_requests WHERE device_hash=? AND request_id=?")
     .bind(p.device_hash,b.requestId).first<{question_hash:string;status:string;answer:string|null}>();
   if(!previous||previous.question_hash!==qHash)return fail(409,"Request ID is bound to a different prompt.");
   if(previous.status==="done")return resp(200,{answer:previous.answer,replayed:true});
   return fail(409,"This request is already processing or interrupted. Check private history before starting a new one.");
 }
 try{
   const result=await c.ask(u,b.question,b.ai,b.requestId);
   const answer=textOf(result);
   await db.prepare("UPDATE wear_requests SET status='done',answer=? WHERE device_hash=? AND request_id=?").bind(answer,p.device_hash,b.requestId).run();
   return resp(200,{answer,isError:!!result.isError});
 }catch{
   // Never run the same request twice automatically after an uncertain paid call.
   return fail(502,"Answer interrupted. Check recent history before creating another request.");
 }
}
