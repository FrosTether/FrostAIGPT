import test from 'node:test';
import assert from 'node:assert/strict';
import { phonePanel, directory } from '../../assets/frosted/phone.js';

test('leaving an optional registration cannot reopen the panel after a slow SMS request', async () => {
  const original = directory.start;
  const storage = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>null}});
  try {
    let current, signedIn=false, finish;
    const close = () => { if(current) current.isConnected=false; current=null; };
    const ui = {
      close, show(c){close(); current=c; c.isConnected=true;},
      el:(_,props)=>props, field:label=>({label}),
      card:(title,message,...rows)=>({title,rows,status(){}})
    };
    const panel=phonePanel({ui,account:()=>signedIn?'sample@example.invalid':''});
    const button = label => current.rows.find(r=>r.textContent===label);
    panel.open();
    button('Return to sign-in').onclick();
    assert.equal(current,null);
    signedIn=true;
    panel.open();
    current.rows.find(r=>r.label).value='+12025550123';
    directory.start=()=>new Promise(resolve=>{finish=resolve;});
    const pending=button('Text me a code').onclick();
    button('Skip for now').onclick();
    finish({session:'fixture',resendAfter:0});
    await pending;
    assert.equal(current,null);
    panel.open();
    assert.equal(current.title,'Register your phone number');
  } finally {
    directory.start=original;
    if(storage) Object.defineProperty(globalThis,'localStorage',storage);
    else delete globalThis.localStorage;
  }
});
