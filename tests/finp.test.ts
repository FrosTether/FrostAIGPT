import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {database} from "./database.ts";
import {sha256Hex} from "../lib/access.ts";
import {handle, type Env} from "../src/app.ts";
import {parseOrder,validateMenu} from "../lib/finp-restaurant.ts";

const fixture = {locationId:"cafe-1", locationName:"Cafe", items:[
  {id:"burger", name:"Classic burger", aliases:["burgers","classic burgers"], priceCents:850, active:true,requiresModifiers:false},
  {id:"tea", name:"Iced tea", aliases:["iced teas"], priceCents:200, active:true,requiresModifiers:false},
  {id:"fries", name:"Fries", aliases:[], priceCents:250, active:false,requiresModifiers:false},
  {id:"combo", name:"Combo", aliases:[],priceCents:1000,active:true,requiresModifiers:true}
]};
const assets={html:"",js:"",css:"",cookie:{html:"Cookie",js:"",css:""}};
const owner="owner-restaurant", second="owner-other", member="member-other";
const token1="a".repeat(64),token2="b".repeat(64),token3="c".repeat(64);
async function setup(){
  const {db,raw}=database();
  let now=Date.now(), calls=0;
  for(const [id,tok] of [[owner,token1],[second,token2],[member,token3]]){
    raw.prepare("INSERT INTO users (id,public_key,name,status,created) VALUES (?,?,?,?,?)").run(id,id,id,"active",now);
    raw.prepare("INSERT INTO sessions (token_hash,user_id,created,expires) VALUES (?,?,?,?)").run(await sha256Hex(tok),id,now,now+365*86400000);
  }
  const env:Env={DB:db,OWNER_USER_IDS:owner+","+second,FINP_WEBHOOK_OWNER:owner};
  const deps={now:()=>now,fetchImpl:(async()=>{calls++;throw new Error("Unexpected external request");}) as typeof fetch};
  const rawRequest=async(path:string,options:RequestInit={})=>handle(new Request("https://test.invalid"+path,options),env,assets,deps);
  const api=async(path:string,body?:unknown,token=token1,headers:Record<string,string>={})=>{
    const r=await rawRequest("/api/cookie/finp"+path,{method:body===undefined?"GET":"POST",headers:{"x-finux":"build",cookie:"fz_session="+token,...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,j:await r.json()};
  };
  const importMenu=async(token=token1)=>api("/menu",{menu:fixture,expectedRevision:null},token);
  async function create(){
    const m=await importMenu();
    assert.equal(m.status,200,JSON.stringify(m));
    const d=await api("/draft",{revision:m.j.menu.revision,transcript:"two classic burgers and one iced tea"});
    assert.equal(d.status,201,JSON.stringify(d));
    return d.j.ticket;
  }
  const confirm=(ticket:any,token=token1,change:Record<string,unknown>={})=>api("/confirm",{id:ticket.id,revision:ticket.revision,subtotalCents:ticket.subtotalCents,confirm:"reviewed-local-only",...change},token);
  return {api,env,raw,rawRequest,create,confirm,importMenu,advance:(ms:number)=>now+=ms,now:()=>now,calls:()=>calls};
}
test("exact menu order and all-or-nothing refusal",()=>{
  const menu=validateMenu(fixture)!;
  assert.deepEqual(parseOrder(menu,"Two classic burgers and one iced tea, please"),null); // comma/pleasantry outside supported grammar
  assert.deepEqual(parseOrder(menu,"two classic burgers and one iced tea"),[
    {id:"burger",name:"Classic burger",quantity:2,priceCents:850},
    {id:"tea",name:"Iced tea",quantity:1,priceCents:200}]);
  for(const words of ["two burgers without ketchup","one burger and nachos","burger no cheese","fries","combo","burger and combo","allergic to nuts","one burger and never mind","0 burgers","13 burgers","two burgers and twelve burgers","burger + fries"])
    assert.equal(parseOrder(menu,words),null,words);
  const ambiguous=validateMenu({...fixture,items:[...fixture.items,{...fixture.items[0],id:"other"}]})!;
  assert.equal(parseOrder(ambiguous,"burger"),null);
  assert.equal(parseOrder(ambiguous,"burgers"),null);
  assert.equal(validateMenu({...fixture,items:[{...fixture.items[0],priceCents:0.01}]}),null);
  assert.equal(validateMenu({...fixture,items:[{...fixture.items[0],requiresModifiers:undefined}]}),null);
});
test("authenticated route, menu version, immutable subtotal and idempotent local confirmation",async()=>{
  const s=await setup();
  assert.equal((await s.api("",undefined,"unknown")).status,401);
  assert.equal((await s.api("",undefined,token3)).status,403);
  assert.equal((await s.rawRequest("/api/cookie/finp",{headers:{cookie:"fz_session="+token1}})).status,403);
  assert.equal((await s.api("",undefined,token1,{"x-frozen-account":second})).status,409);
  const ticket=await s.create();
  assert.equal(ticket.subtotalCents,1900);
  const other=await s.api("",undefined,token2);assert.equal(other.j.menu,null);assert.deepEqual(other.j.tickets,[]);
  assert.equal((await s.confirm(ticket,token2)).status,404);
  assert.equal((await s.confirm(ticket,token1,{subtotalCents:1})).status,409);
  assert.equal((await s.confirm(ticket,token1,{confirm:"yes"})).status,400);
  const one=await Promise.all([s.confirm(ticket),s.confirm(ticket)]);
  assert.equal(one[0].status,200);assert.deepEqual(one[0],one[1]);
  assert.equal(one[0].j.dispatchEnabled,false);
  assert.equal(one[0].j.envelope.state,"reviewed_not_submitted");
  assert.equal(s.raw.prepare("SELECT COUNT(*) n FROM finp_tickets WHERE confirmed IS NOT NULL").get()!.n,1);
  assert.equal(s.calls(),0);
  assert.equal((await s.api("/draft",{revision:ticket.revision,transcript:"burger"})).status,422);
  const next=await s.api("/draft",{revision:ticket.revision,transcript:"burgers"});assert.equal(next.status,201);
  assert.equal((await s.api("/menu",{menu:fixture,expectedRevision:null})).status,409);
  const edited=await s.api("/menu",{menu:{...fixture,items:[{...fixture.items[0],priceCents:990}]},expectedRevision:ticket.revision});
  assert.equal(edited.status,200);assert.equal((await s.confirm(next.j.ticket)).status,409);
  assert.equal((await s.api("/draft",{revision:ticket.revision,transcript:"burgers"})).status,409);
  const revision=edited.j.menu.revision;
  const lt=await s.api("/draft",{revision,transcript:"burgers"});
  s.advance(600001);
  assert.equal((await s.confirm(lt.j.ticket)).status,409);
  s.advance(86400000);
  assert.equal((await s.api("/draft",{revision,transcript:"burgers"})).status,409);
  assert.equal(s.calls(),0);
});
test("authenticated sandbox courier observations are bounded, normalized and never dispatch",async()=>{
  const s=await setup(), d=await s.create();
  assert.equal((await s.confirm(d)).status,200);
  const base="/api/finp/webhooks/";
  const auth="Basic "+btoa("sandbox:random-example-secret-0123456789");
  const dd=(body:unknown,authorization=auth)=>s.rawRequest(base+"doordash",{method:"POST",headers:{authorization},body:JSON.stringify(body)});
  const hook={external_delivery_id:"delivery1",event_name:"DASHER_DROPPED_OFF",created_at:new Date(s.now()).toISOString(),dropoff_phone_number:"555-0199",pickup_address:"private"};
  assert.equal((await dd(hook)).status,404);
  s.env.FINP_SANDBOX_WEBHOOKS="yes";s.env.FINP_DD_BASIC_AUTH=auth;s.env.FINP_UBER_SIGNING_KEY="sandbox-random-long-signing-key";
  assert.equal((await dd(hook,"Basic forged")).status,401);
  assert.equal((await dd(hook)).status,200); assert.equal(s.raw.prepare("SELECT COUNT(*) n FROM finp_delivery_events").get()!.n,0);
  assert.equal((await s.api("/link",{id:d.id,provider:"doordash",deliveryId:"delivery1"},token2)).status,403);
  assert.equal((await s.api("/link",{id:d.id,provider:"doordash",deliveryId:"delivery1"})).status,200);
  assert.equal((await s.api("/link",{id:d.id,provider:"doordash",deliveryId:"delivery1"})).status,409);
  assert.equal((await dd(hook)).status,200);assert.equal((await dd({...hook,dropoff_phone_number:"changed"})).status,200);
  assert.equal((await dd({...hook,event_name:"DASHER_PICKED_UP",created_at:new Date(s.now()-10000).toISOString()})).status,200);
  const state=await s.api("");assert.equal(state.j.tracking[0].event_name,"DASHER_DROPPED_OFF");assert.equal(state.j.tracking.length,2);
  assert.doesNotMatch(JSON.stringify(state.j.tracking),/555-0199|private|changed/);
  assert.equal((await s.api("/link",{id:d.id,provider:"uber",deliveryId:"del_one"})).status,200);
  const uberEvent={kind:"event.delivery_status",id:"evt_one",delivery_id:"del_one",status:"delivered",created:new Date(s.now()).toISOString(),live_mode:false,data:{name:"private"}};
  const exact=JSON.stringify(uberEvent).replace('"private"','"pr\\u0069vate"');
  const key=s.env.FINP_UBER_SIGNING_KEY!;
  const sig=(body:string)=>createHmac("sha256",key).update(body).digest("hex");
  const uber=(body:string,signature:string)=>s.rawRequest(base+"uber",{method:"POST",headers:{"x-uber-signature":signature},body});
  assert.equal((await uber(exact,sig(JSON.stringify(uberEvent)))).status,401);
  assert.equal((await uber(exact,sig(exact))).status,200);
  assert.equal((await uber(exact,sig(exact))).status,200);
  const prod=JSON.stringify({...uberEvent,id:"evt_live",live_mode:true});
  assert.equal((await uber(prod,sig(prod))).status,403);
  assert.equal((await s.rawRequest(base+"doordash",{method:"POST",headers:{authorization:auth},body:"x".repeat(65537)})).status,413);
  assert.equal(s.raw.prepare("SELECT COUNT(*) n FROM finp_delivery_events").get()!.n,3);assert.equal(s.calls(),0);
  assert.deepEqual((await s.api("",undefined,token2)).j.tracking,[]);
});
