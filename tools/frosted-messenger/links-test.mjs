import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {socialUrl,spotItem,readProfile}=await import('data:text/javascript;base64,'+(await readFile('assets/frosted/links.js')).toString('base64'));

assert.equal(socialUrl('YouTube','@frosted'),'https://www.youtube.com/@frosted');
assert.equal(socialUrl('YouTube','youtube.com/@frosted'),'https://youtube.com/@frosted');
assert.equal(socialUrl('Instagram','jake.tv'),'https://www.instagram.com/jake.tv');
assert.equal(socialUrl('Instagram','http://instagram.com/jake'),'https://instagram.com/jake');
assert.equal(socialUrl('Discord','https://discord.gg/abc'),'https://discord.gg/abc');
assert.equal(socialUrl('Website','example.org'),'https://example.org/');
for(const [label,value] of [['YouTube','https://evil.example/@frosted'],['YouTube','https://youtube.com.evil.example/a'],
  ['YouTube','https://notyoutube.com/a'],['YouTube','https://youtube.com@evil.example/a'],['Website','javascript:alert(1)'],
  ['Website','https://127.0.0.1/'],['Website','localhost'],['Discord','someone'],['X','a b'],['Unknown','https://example.org/']])
  assert.equal(socialUrl(label,value),'',label+' '+value);

for(const [title,url] of [['',' https://a.example'],['Song','javascript:alert(1)'],['Song','https://user@a.example/'],['Song','not a link']]) assert.equal(spotItem(title,url),null,title+' '+url);
assert.deepEqual(spotItem('two\nlines','a.example'),{title:'two lines',url:'https://a.example/'});
// Profiles come from other people: only what passes the same checks is shown.
const photo='data:image/jpeg;base64,/9j/4AAQ';
assert.deepEqual(readProfile({name:' Jay \n Bee ',photo,links:[{label:'X',url:'https://x.com/jay'},{label:'X',url:'https://evil.example/jay'},null],spots:[{title:'Song',url:'https://a.example/'},{title:'Bad',url:'javascript:alert(1)'},7]}),
  {name:'Jay Bee',photo,links:[{label:'X',url:'https://x.com/jay'}],spots:[{title:'Song',url:'https://a.example/'}]});
for(const bad of [null,'x',7,{},{name:{},photo:'https://evil.example/pixel',links:'no',spots:{}},{photo:'data:image/svg+xml;base64,AAAA'}]){
  const p=readProfile(bad);
  assert.equal(p.photo,'');assert.deepEqual([p.links,p.spots],[[],[]]);assert.ok(p.name);
}
console.log('Social link, Spot and profile checks passed.');
