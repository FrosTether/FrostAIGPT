const {test}=require("node:test");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {readFileSync}=require("node:fs");
const {createHash,randomBytes}=require("node:crypto");
const {handleWear}=require(process.env.WEAR_TEST_MODULE || "/tmp/finux-wear-bridge/wear.js");
const sha=s=>createHash("sha256").update(s).digest("hex");
function fixture(){
 const sqlite=new DatabaseSync(":memory:");
 sqlite.exec(readFileSync("backend/wear.sql","utf8"));
 sqlite.exec("CREATE TABLE users(id TEXT PRIMARY KEY,name TEXT,status TEXT); INSERT INTO users VALUES ('alice','Alice','active'),('bob','Bob','active')");
 let calls=0,now=1700000000000;
 const db={prepare:sql=>({bind:(...a)=>{const q=sqlite.prepare(sql);return {first:async()=>q.get(...a)||null,run:async()=>({meta:{changes:Number(q.run(...a).changes)}}),all:async()=>({results:q.all(...a)})};}})};
 const request=async(path,body,opts={})=>{
    const headers={"Content-Type":"application/json","X-Finux-Wear":"1"};
    if(opts.token)headers.Authorization="Bearer "+opts.token;
    if(opts.user){headers["X-Finux"]="build";headers.Origin=opts.origin??"https://frozengpt.finux.tech";}
    const cfg={db,now,currentUser:async()=>opts.user?{id:opts.user,name:opts.user,status:"active"}:null,siteAccess:async id=>["alice","bob"].includes(id),ask:async(u,q,ai,id)=>{calls++;return {content:[{type:"text",text:u.id+":"+q+":"+id}]};},recent:async u=>({content:[{type:"text",text:u.id+" history"}]})};
    const response=await handleWear(new Request("https://frozengpt.finux.tech/api/wear/"+path,{method:"POST",headers,body:JSON.stringify(body)}),cfg);
    return [response.status,await response.json()];
 };
 const pair=async()=>{const token=randomBytes(32).toString("hex");const [status,data]=await request("start",{deviceHash:sha(token)});assert.equal(status,201);return {token,code:data.code};};
 return {request,pair,advance:ms=>now+=ms,calls:()=>calls,close:()=>sqlite.close()};
}
test("pairing, origin/auth, isolated membership, retry, history and revocation",async()=>{
 const f=fixture();try{
 const {token,code}=await f.pair();
 assert.deepEqual(await f.request("status",{},{token}),[200,{status:"pending"}]);
 assert.equal((await f.request("approve",{code}))[0],403);
 assert.equal((await f.request("approve",{code},{user:"alice",origin:"https://bad.example"}))[0],403);
 assert.equal((await f.request("recent",{},{token}))[0],401);
 assert.equal((await f.request("approve",{code},{user:"alice"}))[0],200);
 assert.equal((await f.request("approve",{code},{user:"bob"}))[0],400);
 assert.equal((await f.request("status",{},{token}))[1].status,"approved");
 assert.equal((await f.request("status",{},{token:randomBytes(32).toString("hex")}))[0],401);
 const q={question:"Review the Rust tests",ai:"auto",requestId:"28a83a27-e16b-4b47-b0e4-c666dbf2c274"};
 assert.equal((await f.request("ask",q,{token}))[0],200);
 assert.equal((await f.request("ask",q,{token}))[1].replayed,true);
 assert.equal(f.calls(),1);
 assert.equal((await f.request("ask",{...q,question:"Another prompt"},{token}))[0],409);
 assert.equal((await f.request("recent",{},{token}))[1].answer,"alice history");
 assert.equal((await f.request("revoke-all",{},{user:"bob"}))[0],200);
 assert.equal((await f.request("status",{},{token}))[1].status,"approved");
 assert.equal((await f.request("revoke",{},{token}))[0],200);
 assert.equal((await f.request("status",{},{token}))[0],401);
 }finally{f.close();}
});
test("expiration is enforced before and after approval",async()=>{
 const f=fixture();try{
 const a=await f.pair();f.advance(5*60_000+1);assert.equal((await f.request("approve",{code:a.code},{user:"alice"}))[0],400);
 const b=await f.pair();assert.equal((await f.request("approve",{code:b.code},{user:"alice"}))[0],200);
 f.advance(30*86400_000+1);assert.equal((await f.request("status",{},{token:b.token}))[0],401);
 }finally{f.close();}
});
