import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const js = await readFile(new URL('../../assets/frosted/direct.js',import.meta.url));
const {direct}=await import('data:text/javascript;base64,'+js.toString('base64'));
const a='a@example.org', b='b@example.org', body='A'.repeat(7800);
const events={}, seen=[];
let inbound, wire, connected=true;
const conn={authenticated:true,getUniqueId:()=>1,send:x=>wire=x,
  addHandler(f,ns,name,type){assert.equal(name,'message');assert.equal(type,'chat');inbound=f;return f;},
  deleteHandler(f){assert.equal(f,inbound);}};
const api={connection:{get:()=>conn,connected:()=>connected},listen:{on:(n,f)=>events[n]=f},user:{jid:()=>a+'/device'}};
function build(attrs){
  return {attrs,children:[],c(localName,{xmlns}){this.children.push({localName,namespaceURI:xmlns});return this;},
    t(textContent){this.children[0].textContent=textContent;return this;},up(){return this;},tree(){return this;}};
}
const route=direct(api,{receiveDirect:(...args)=>seen.push(args)},build);
assert.equal(route.send(a,b,body),false);
events.connected();events.reconnected();
assert.equal(route.send(a,b,body),true);
assert.deepEqual(wire.children.map(n=>n.localName),['sealed','no-store','no-copy']);
for(const args of [[b,a,body],[a,a,body],[a,b,'plain'],[a,b,body.repeat(3)],[a,'bad',body]])
  assert.equal(route.send(...args),false);
const input=(from,to,children=wire.children)=>inbound({children,getAttribute:k=>({from,to})[k]});
input(b+'/dev',a);
input(a,a); input(b,b); input(b,a,[]);input(b,a,[...wire.children,...wire.children]);
input(b,a,[{...wire.children[0],textContent:'plain'}]);
input(b,a,[{...wire.children[0],namespaceURI:'fake'}]);
connected=false; input(b,a); assert.equal(route.send(a,b,body),false);
assert.deepEqual(seen,[[a,b,body]]);
console.log('Direct transport routing, reconnect, bounds and no-fallback tests passed');
