// Discovery sends the server name only. Never probe a guessed login endpoint.
export function serverOf(jid) {
  const m=/^[^@\s/]{1,128}@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(jid);
  if(!m || m[1].length>253 || !/[a-z]$/i.test(m[1]) || m[1].split('.').some(s=>s.length>63||s.startsWith('-')||s.endsWith('-'))) throw Error('Enter your full XMPP address, like name@example.org.');
  return m[1].toLowerCase();
}
export function selectEndpoint(domain,links){
  for (const [rel,protocol] of [['websocket','wss:'],['xbosh','https:']]) {
    for(const link of links){
      if(link.rel!=='urn:xmpp:alt-connections:'+rel)continue;
      try{
        const url=new URL(link.href);
        if(url.protocol!==protocol || url.username || url.password || url.hash)continue;
        if(url.hostname!==domain && !url.hostname.endsWith('.'+domain))continue;
        return {websocket_url:rel==='websocket'?url.href:'',bosh_service_url:rel==='xbosh'?url.href:''};
      }catch{}
    }
  }
  return null;
}
export async function discover(jid,request=fetch,limit=9000){
  const domain=serverOf(jid), controller=new AbortController();
  // Published at https://jabber.hot-chilli.net/server-specifications/
  // Only for this exact provider, never redirect another domain's login.
  if(domain==='jabber.hot-chilli.net')return {websocket_url:'wss://jabber.hot-chilli.net/xmpp-websocket',bosh_service_url:'https://jabber.hot-chilli.net/http-bind'};
  const timer=setTimeout(()=>controller.abort(),limit);
  try{
    const read=async json=>{
      const response=await request('https://'+domain+'/.well-known/host-meta'+(json?'.json':''),{
        signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'
      });
      if(!response.ok || Number(response.headers.get('content-length'))>65536)return null;
      const body=await response.text();
      if(body.length>65536)return null;
      const links=json?JSON.parse(body).links:Array.from(new DOMParser().parseFromString(body,'application/xml').getElementsByTagNameNS('*','Link'),n=>({rel:n.getAttribute('rel'),href:n.getAttribute('href')}));
      return selectEndpoint(domain,links);
    };
    const chosen=await new Promise(resolve=>{
      let remaining=2;
      for(const json of [false,true])read(json).catch(()=>null).then(v=>{if(v||!--remaining)resolve(v);});
    });
    if(!chosen)throw Error('Could not find a secure chat endpoint for '+domain+'. Check your connection and address. Ask your provider about XMPP WebSocket or BOSH support.');
    return chosen;
  }finally{clearTimeout(timer);controller.abort();}
}
