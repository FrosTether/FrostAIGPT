import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const src=await readFile(new URL('../../assets/frosted/signin.js',import.meta.url));
const {serverOf,selectEndpoint,discover}=await import('data:text/javascript;base64,'+src.toString('base64'));
const jid='alice@example.org';
for(const name of ['alice','https://wrong','x@127.0.0.1','bad@example..org','x@e.org/x'])assert.throws(()=>serverOf(name));
const link=href=>({rel:'urn:xmpp:alt-connections:websocket',href});
for(const url of ['ws://example.org','wss://example.org.invalid','wss://user@example.org','wss://badexample.org'])assert.equal(selectEndpoint('example.org',[link(url)]),null);
const endpoint='wss://chat.example.org/xmpp-websocket';
const wait=(_,options)=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('timeout'))));
const result=await discover(jid,async(url,opt)=>{
  assert(!url.includes('alice'));assert.equal(opt.credentials,'omit');
  if(!url.endsWith('.json'))return wait(url,opt);
  return new Response(JSON.stringify({links:[link(endpoint)]}));
});
assert.equal(result.websocket_url,endpoint);
assert.equal(selectEndpoint('example.org',[{rel:'urn:xmpp:alt-connections:xbosh',href:'https://example.org/http-bind'}]).bosh_service_url,'https://example.org/http-bind');
await assert.rejects(discover(jid,wait,20),/secure chat endpoint/);
console.log('Sign-in discovery, endpoint restrictions and timeout passed');
