import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const load=async file=>import('data:text/javascript;base64,'+(await readFile('assets/frosted/'+file)).toString('base64'));
const {validPin,findRoomCode,newRoomId,inviteText}=await load('rooms.js');
const {socialUrl,readSocials,writeSocials,spotItem,readSpot,writeSpot}=await load('socials.js');

for(const pin of ['1234','000000','123456789012'])assert.ok(validPin(pin),pin);
for(const pin of ['','123','1234567890123','12a4','12 34','１２３４'])assert.ok(!validPin(pin),pin);

const id=newRoomId('Movie Night! 🎬');
assert.match(id,/^movie-night-[a-km-z2-9]{12}$/);
assert.notEqual(newRoomId('Movie Night'),newRoomId('Movie Night'));
assert.match(newRoomId('🎬'),/^room-/);
const code=id+'@rooms.example.org';
assert.equal(findRoomCode(inviteText('Movie Night',code)),code);
assert.equal(findRoomCode('xmpp:'+code+'?join'),code);
assert.equal(findRoomCode('hello'),'');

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

const links=[{label:'YouTube',url:'https://www.youtube.com/@frosted'},{label:'X',url:'https://x.com/frosted'}];
assert.deepEqual(readSocials(writeSocials(links,'I like hockey')),{links,other:'I like hockey'});
assert.deepEqual(readSocials('YouTube: https://evil.example/x').links,[]);
assert.deepEqual(readSocials(''),{links:[],other:''});
// A spot shares the free text of the profile with social links and the person's own words.
const items=[{title:'My beat: part 2',url:'https://soundcloud.com/jay/tape'}];
const saved=readSocials(writeSocials(links,writeSpot(items,'I like hockey')));
assert.deepEqual(saved.links,links);
assert.deepEqual(readSpot(saved.other),{items,other:'I like hockey'});
for(const [title,url] of [['',' https://a.example'],['Song','javascript:alert(1)'],['Song','https://user@a.example/'],['Song','not a link']]) assert.equal(spotItem(title,url),null,title+' '+url);
assert.deepEqual(readSpot('Spot - Song: javascript:alert(1)').items,[]);
assert.deepEqual(spotItem('two\nlines','a.example'),{title:'two lines',url:'https://a.example/'});
console.log('Room codes, PIN rules and social link checks passed.');
