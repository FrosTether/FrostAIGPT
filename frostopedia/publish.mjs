// Single homepage release. Only this version and this HTML are authorized.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';
const previous='e1d9a71c-656c-491b-807b-a71e8940821d';
const before='17d0f3a39a41b31cdae71a4295a6eac453157580';
const html=readFileSync(new URL('./index.html',import.meta.url),'utf8');
const digest=createHash('sha256').update(html).digest('hex');
assert.equal(digest,'5d0f891d7635eb6e3c8cb876edc45d5b117138fb3d91cd749ddbc304ef5c53f5');
assert.equal((html.match(/^\['/gm)||[]).length,44);
for (const marker of ['FrostOpedia','FrostBlocks','GoogleQoin','Sound Lab','id="developers"','id="faq"','id="projects"','id="contact"','id="lab"','https://finux.tech/']) assert(html.includes(marker),marker);
new Function(html.split('<script>')[1].split('</script>')[0]);
const entry=`import original from './prior.mjs';
export * from './prior.mjs';
const page=${JSON.stringify(html)};
export default {
 ...original,
 async fetch(req,env,ctx) {
   const url=new URL(req.url);
   if(url.hostname!=='finux.tech'||url.pathname!=='/'||!['GET','HEAD'].includes(req.method))return original.fetch(req,env,ctx);
   const old=await original.fetch(req,env,ctx);
   if(old.status!==200||!old.headers.get('content-type')?.includes('text/html'))return old;
   const h=new Headers(old.headers);
   for(const name of ['content-length','content-encoding','etag','content-md5','last-modified','digest','content-digest','content-range'])h.delete(name);
   h.set('content-type','text/html; charset=utf-8');
   h.set('cache-control','no-cache');
   h.set('x-finux-home','frostopedia-1');
   return new Response(req.method==='HEAD'?null:page,{headers:h});
 }
};`;
async function test(){
 const original='export default {fetch(req){return new Response("original",{headers:{"content-type":"text/html","x-frame-options":"DENY","etag":"old"}})}}';
 const url=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
 const w=(await import(url(entry.replaceAll('./prior.mjs',url(original))))).default;
 const root='https://finux.tech/';
 for(const [uri,method,answer] of [[root,'GET',html],[root+'?src=home','GET',html],[root,'HEAD',''],[root,'POST','original'],[root+'projects/whitepaper','GET','original'],['https://www.finux.tech/','GET','original']]){
   const r=await w.fetch(new Request(uri,{method}));
   assert((await r.text())===answer);
   assert.equal(r.headers.get('x-frame-options'),'DENY');
   assert.equal(r.headers.has('etag'),answer==='original');
 }
 console.log('FrostOpedia HTML, script and isolated routing passed');
}
const versions='/workers/workers/finux-home/versions', deployments='/workers/scripts/finux-home/deployments';
function check(ok,reason){if(!ok)throw Error(reason)}
async function api(path,body){
 const {CLOUDFLARE_ACCOUNT_ID:id,CLOUDFLARE_API_TOKEN:key}=process.env;
 check(id&&key,'Missing production settings');
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+id+path,{
    signal:AbortSignal.timeout(30000),redirect:'error',method:body?'POST':'GET',
    headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:body&&JSON.stringify(body)
 });
 const data=await r.json();
 check(r.ok&&data.success,'Cloudflare HTTP '+r.status+' code '+Number(data.errors?.[0]?.code||0));
 return data.result;
}
async function live(){
 const list=(await api(deployments)).deployments.sort((a,b)=>Date.parse(b.created_on)-Date.parse(a.created_on));
 const traffic=list[0]?.versions;
 check(traffic?.length===1&&traffic[0].percentage===100,'Unrecognized production traffic');
 return traffic[0].version_id;
}
async function activate(from,to,message){
 check(await live()===from,'Deployment changed. Stopping.');
 await api(deployments,{strategy:'percentage',versions:[{version_id:to,percentage:100}],annotations:{'workers/message':message}});
 check(await live()===to,'Unexpected active version');
}
async function publicRead(path){
 const r=await fetch('https://finux.tech'+path,{redirect:'manual',signal:AbortSignal.timeout(12000),headers:{'cache-control':'no-cache'}});
 check(r.status===200,'Public check failed for '+path+' HTTP '+r.status);
 return await r.text();
}
const paths=['/projects/whitepaper','/proof-of-resonance-work','/discussions','/robots.txt','/sitemap.xml'];
async function release(){
 const e=process.env;
 check(e.GITHUB_EVENT_NAME==='push'&&e.GITHUB_REF==='refs/heads/main'&&e.GITHUB_REPOSITORY==='FrosTether/FrostAIGPT'&&JSON.parse(readFileSync(e.GITHUB_EVENT_PATH,'utf8')).before===before,'Unexpected release');
 check(await live()===previous,'Active version changed');
 const current=await api(versions+'/'+previous+'?include=modules');
 check(current.id===previous && current.modules?.length===1 && !current.assets && !current.bindings?.length && current.compatibility_date==='2026-10-07','Unexpected Worker settings');
 const m=current.modules[0];
 check(m.name===current.main_module&&m.content_type==='application/javascript+module','Unexpected module');
 const code=Buffer.from(m.content_base64,'base64').toString('utf8');
 check(['Sound Lab','finux.tech','/projects/whitepaper','/proof-of-resonance-work','/discussions','FrostQoin','/robots.txt'].every(x=>code.includes(x)),'Worker does not match homepage');
 const old=await publicRead('/');
 check(old.includes('Sound Lab')&&!old.includes('FrostOpedia'),'Public page changed');
 const backups=await Promise.all(paths.map(publicRead));
 console.log('Verified homepage. Rollback version',previous);
 const draft=await api(versions,{
   compatibility_date:current.compatibility_date,compatibility_flags:current.compatibility_flags,usage_model:current.usage_model,
   main_module:'frostopedia.mjs',annotations:{'workers/message':'FrostOpedia homepage only'},
   modules:[{name:'prior.mjs',content_type:m.content_type,content_base64:m.content_base64},
            {name:'frostopedia.mjs',content_type:m.content_type,content_base64:Buffer.from(entry).toString('base64')}]
 });
 check(draft.id&&draft.id!==previous,'Missing candidate');
 const candidate=await api(versions+'/'+draft.id+'?include=modules');
 check(candidate.main_module==='frostopedia.mjs'&&candidate.modules?.length===2&&candidate.modules.some(x=>x.name==='prior.mjs'&&x.content_base64===m.content_base64)&&candidate.modules.some(x=>x.name==='frostopedia.mjs'&&Buffer.from(x.content_base64,'base64').toString()===entry),'Unexpected upload');
 try {
   await activate(previous,draft.id,'Publish FrostOpedia on finux.tech');
   for(let i=0;i<6;i++){
     try {
       const [page,...other]=await Promise.all(['/',...paths].map(publicRead));
       check(page.includes('<title>FrostOpedia')&&page.includes('GoogleQoin')&&page.includes('id="lab"'),'New home not visible');
       check(other.every((p,j)=>p===backups[j]),'Existing route changed');
       check(await live()===draft.id,'Concurrent release');
       console.log('Verified FrostOpedia on finux.tech and five unchanged routes. Active version',draft.id);
       return;
     }catch(err){if(i===5)throw err;await sleep(4000)}
   }
 }catch(err){
   if(await live()===draft.id){
     await activate(draft.id,previous,'Restore previous Finux homepage');
     console.log('Restored previous homepage version');
   }
   throw err;
 }
}
await test();
if(process.argv[2]==='--publish')await release();
