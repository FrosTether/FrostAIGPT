// Each distinct answer is one class. Train a small, sparse multiclass
// passive-aggressive model; include an empty "other" class even for one lesson.
export const MAX = 300
const clean = s=>s.normalize('NFKC').toLowerCase().replace(/[’]/g,"'").replace(/\s+/g,' ').trim()
export const key = s=>clean(s).replace(/[.!?]+$/,'').trim()
const stop = new Set("the to or in at it of this that how is are can could tell me do a an my you your i what please about for on and does what's".split(' '))
function features(s) {
  const v = new Map()
  const words = clean(s).match(/[\p{L}\p{M}\p{N}]+(?:'[a-z]+)?|[+#]+/gu) || []
  const put = (k,x)=>v.set(k,x)
  if(!words.length) put('sym:'+clean(s),1)
  const kept = words.filter(w=>!stop.has(w))
  let prev
  for(const w of kept.length ? kept : words) {
    put('w:'+w,1.6)
    if(prev) put('p:'+prev+' '+w,0.66)
    prev=w
    const a = Array.from(' '+w+' ')
    for(let i=0;i+2<a.length;i++) put('c:'+a.slice(i,i+3).join(''),.49)
  }
  for(const w of words) if(stop.has(w)) put('s:'+w,.18)
  return v
}
function unit(v,df,n) {
  let mag = 0
  for(const [k,x] of v){
    const z=x*(1+Math.log((n+2)/(1+(df.get(k)||0)))*.49)
    mag+=z*z; v.set(k,z)
  }
  mag=Math.sqrt(mag)||1
  for(const [k,x] of v) v.set(k,x/mag)
  return v
}
function dot(x,w) {
  let y=0
  for(const [k,a] of x)y+=a*(w.get(k)||0)
  return y
}
function update(w,x,delta) {
  for(const [k,a] of x)w.set(k,(w.get(k)||0)+a*delta)
}
export function fit(rows) {
  const df = new Map(), cats = [...new Set(rows.map(r=>r.a))]
  const weights = Array.from({length:cats.length+1},()=>new Map())
  const docs=rows.map(r=>{
    const v=features(r.q)
    for(const k of v.keys())df.set(k,(df.get(k)||0)+1)
    return {v,label:cats.indexOf(r.a)+1,r}
  })
  for(const d of docs)unit(d.v,df,docs.length)
  let steps=0
  for(let epoch=0;epoch<8;epoch++){
    let changed=0
    for(const d of docs) {
      let neg=0, best=dot(d.v,weights[0])
      for(let y=1;y<weights.length;y++){
        if(y===d.label)continue
        const z=dot(d.v,weights[y])
        if(z>best){best=z;neg=y}
      }
      const loss = 1+best-dot(d.v,weights[d.label])
      if(loss<.001)continue
      const delta=Math.min(.65,loss/2)
      update(weights[d.label],d.v,delta);update(weights[neg],d.v,-delta)
      changed++;steps++
    }
    if(!changed)break
  }
  function predict(q) {
    const literal=rows.find(r=>key(r.q)===key(q))
    if(literal)return {row:literal,score:1,exact:true}
    if(!rows.length)return null
    const x=unit(features(q),df,docs.length)
    const ranks=weights.map((w,y)=>({y,z:dot(x,w)})).sort((a,b)=>b.z-a.z)
    const [top,next]=ranks
    if(!top.y||top.z<.08||top.z-next.z<.055)return null
    let near=null, good=0, other=0
    for(const {r,v,label} of docs) {
      const s=dot(x,v)
      if(label!==top.y)other=Math.max(other,s)
      else if(s>good){good=s;near=r}
    }
    // Abstain on low overlap or ambiguous alternatives. This cosine is not a probability.
    if(good<.53 || good-other<.07)return null
    return {row:near,score:good,exact:false}
  }
  return {predict,steps,classes:cats.length}
}
export function validate(rows) {
  if(!Array.isArray(rows)||rows.length>MAX)throw Error('Use up to '+MAX+' lessons per collection.')
  const ids=new Set()
  let sum=0
  return rows.map((r,i)=>{
    if(typeof r?.q!=='string'||typeof r.a!=='string'||!key(r.q)||!r.a.trim())throw Error('Lesson '+(i+1)+' needs a question and an answer.')
    const q=r.q.trim(),a=r.a.trim()
    if(q.length>480||a.length>4000)throw Error('Limit each question to 480 characters and each answer to 4,000.')
    if(ids.has(key(q)))throw Error('This question already has an answer. Edit the saved lesson instead.')
    ids.add(key(q));sum+=q.length+a.length
    if(sum>800000)throw Error('Collection exceeds 800,000 characters. Export and start a new collection.')
    return {q,a}
  })
}
export function jsonl(rows) {
  return validate(rows).map(({q,a})=>JSON.stringify({messages:[{role:'user',content:q},{role:'assistant',content:a}]})).join('\n')+'\n'
}
export function parse(data) {
  const trimmed=data.replace(/^\uFEFF/,'').trim()
  let records
  try{
    const obj=JSON.parse(trimmed)
    records=Array.isArray(obj)?obj:(obj.format==='frostwaiv/1'?obj.lessons:[obj])
  }catch{
    records=trimmed.split(/\r?\n/).filter(s=>s.trim()).map((s,i)=>{
      try{return JSON.parse(s)}catch{throw Error('Check the JSON on line '+(i+1)+'.')}
    })
  }
  if(!Array.isArray(records)||!records.length) throw Error('No lessons found.')
  return validate(records.map(r=>{
    if(r?.messages){
      const m=r.messages
      if(!Array.isArray(m)||m.length!==2||m[0]?.role!=='user'||m[1]?.role!=='assistant')
        throw Error('Use single question and answer pairs. Full conversations are excluded.')
      return {q:m[0].content,a:m[1].content}
    }
    return {q:r?.q??r?.question,a:r?.a??r?.answer}
  }))
}
