import test from "node:test";
import assert from "node:assert/strict";
import {check,recommend,type Status} from "../src/client/waiv-route.ts";
import {handle, type Env} from "../src/app.ts";
import {database} from "./database.ts";

const ids=["anthropic","openai","gemini","xai","meta"] as const;
const names=["claude-demo","gpt-demo","gemini-demo","grok-demo","muse-demo"];
const available:Status[]=ids.map((id,i)=>({id,model:names[i],state:"listed"}));
test("no catalog call for a missing credential",async()=>{
  let calls=0;
  assert.deepEqual(await check("meta",false,undefined,async()=>{calls++;return []}),{id:"meta",state:"missing"});
  assert.equal(calls,0);
});
test("each of the five catalogs is checked independently with no prompt",async()=>{
  const seen:string[]=[];
  const rows=await Promise.all(ids.map((name,i)=>check(name,true,undefined,async id=>{
    seen.push(id);if(id==="xai")throw Error("connection error");
    return ["","embed","gpt-image-1","<script>",names[i]];
  })));
  assert.deepEqual(seen,ids);
  assert.deepEqual(rows.map(r=>r.state),["listed","listed","listed","error","listed"]);
  assert.equal(recommend(rows,"Grok please").pick,"gemini");
  assert.equal(recommend(rows,"Please use Muse").pick,"meta");
});
test("routing suggests only listed models and prefers explicit names",()=>{
  assert.equal(recommend(available,"debug this code").pick,"openai");
  assert.equal(recommend(available,"review this document").pick,"anthropic");
  assert.equal(recommend(available,"",true).pick,"gemini");
  assert.equal(recommend(available,"critique this plan").pick,"xai");
  assert.equal(recommend(available,"brainstorm ideas").pick,"gemini");
  assert.equal(recommend(available,"Ask Claude to debug code").pick,"anthropic");
  assert.equal(recommend([],"what is this").pick,undefined);
});
test("model names must match returned usable entries",async()=>{
  assert.equal((await check("openai",true,"gpt-stale",async()=>["gpt-image-1","tts-1","text-embedding-3"])).state,"empty");
  assert.equal((await check("gemini",true,"gemini-chosen",async()=>["gemini-new","gemini-chosen"])).model,"gemini-chosen");
});
test("nothing is framed (the trainer is local-only) and the chat itself cannot be framed",async()=>{
  const {db}=database();
  const r=await handle(new Request("https://frozengpt.finux.tech/"),{DB:db} as Env,{html:"shell",js:"",css:""});
  const csp=r.headers.get("content-security-policy")||"";
  assert.match(csp,/frame-src 'none';/);
  assert.doesNotMatch(csp,/wav\.finux\.tech/);
  assert.match(csp,/frame-ancestors 'none'/);
  assert.match(csp,/connect-src 'self';/);
});
