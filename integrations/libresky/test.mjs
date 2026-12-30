import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {readiness,session} from "./libresky.mjs";
const env = {FROSTBOX_AI_KEY:randomBytes(32).toString("base64url"),FROSTBOX_AI_URL:"https://local.example",FROSTBOX_GPT_KEY:"ls_"+randomBytes(32).toString("hex")};
test("Salvador is the default, preferences are per session, and switching costs no tokens",async()=>{
  const a = session({}), b = session({});
  assert.match(await a.answer("frozen-ai","Switch to Luna."),/Luna/);
  assert.equal(b.persona().name,"Salvador");
  assert.equal(a.select("teacher").name,"Teacher");
  assert.match(await a.answer("frozengpt","Speak plainly"),/assistant/);
  await a.answer("frozengpt","Reset my style");
  assert.equal(a.persona().name,"Salvador");
});
test("each key goes only to the selected destination, with one current turn",async()=>{
  const calls=[];
  const client=session(env,"salvador",async(url,opts)=>{
    const data=JSON.parse(opts.body); calls.push({url,data,opts});
    return Response.json({model:data.model,choices:[{message:{content:"ok"}}]});
  });
  await client.answer("frozen-ai","first");
  await client.answer("frozengpt","second");
  assert.equal(calls.length,2);
  assert.equal(calls[0].url,"https://local.example/v1/frostbox/chat/completions");
  assert.equal(calls[1].url,"https://frozengpt.finux.tech/v1/frostbox/chat/completions");
  assert.equal(calls[0].opts.headers.authorization,"Bearer "+env.FROSTBOX_AI_KEY);
  assert.equal(calls[1].opts.headers.authorization,"Bearer "+env.FROSTBOX_GPT_KEY);
  assert.equal(calls[1].opts.redirect,"error");
  assert.ok(!calls[1].opts.body.includes("first"));
});
test("no HTTP, credentials in URL, leaked provider errors or fan-out",async()=>{
  assert.match(readiness({})["frozengpt"],/Needs/);
  for(const url of ["http://example.org","https://name@example.org","https://example.org/wrong"]) {
    assert.match(readiness({...env,FROSTBOX_AI_URL:url})["frozen-ai"],/Needs/);
  }
  let count=0;
  const client=session(env,"salvador",async()=>{count++; throw Error(env.FROSTBOX_GPT_KEY)});
  await assert.rejects(client.answer("frozengpt","question"),/^Error: LibreSky could not get an answer from frozengpt$/);
  assert.equal(count,1);
});
