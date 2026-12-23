import {databaseURL} from '../firebase-target.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Buffer} from 'node:buffer'
import sharp from 'sharp'
import {readFileSync} from 'node:fs'
import {blankCard,duplicate,thumbnail} from '../edge/thumbnail.mjs'
import {photoBatch,permittedPhoto} from '../edge/photos.mjs'
import {refreshEdition} from '../community/edition.mjs'
import {formatEdition} from '../edition.mjs'
import {articleID} from '../feeds/parse.mjs'

const photo = n => {
  const url='https://www.nasa.gov/story/'+n
  return {id:articleID(url),url,source:'NASA',imageURL:'https://www.nasa.gov/wp-content/uploads/2026/11/photo00'+n+'.jpg?w=960',
    imageCredit:'NASA/Jane Doe',imageSourceURL:url,review:{safety:'passed',sourceStatus:'matched'}}
}
test('cover approval is restricted to direct media, including on a cache hit',async()=>{
  assert.ok(permittedPhoto(photo(1)))
  for(const patch of [{source:'unknown'},{imageURL:'https://example.invalid/foo.jpg'},
    {imageCredit:'File photo · Launch · NASA / Commons · CC0'},{imageSourceURL:'https://www.nasa.gov/story/3'},
    {imageURL:'https://www.nasa.gov/wp-content/uploads/2026/11/photo001.jpg?other=1'},
    {imageURL:'https://www.nasa.gov.example.com/wp-content/uploads/2026/11/photo001.jpg?w=960'},
    {review:{safety:'passed',sourceStatus:'unverified'}}])assert.equal(permittedPhoto({...photo(1),...patch}),false)
  const batch=photoBatch()
  let checked=0
  const same=async()=>{checked++;return {jpeg:Buffer.from('same screened bytes')}}
  const rows=[photo(1),{...photo(2),englishRank:1},photo(3)]
  await batch.attach(rows,{},same)
  assert.equal(checked,3)
  assert.equal(batch.ids.size,1)
  assert.equal(rows[0].imageURL,undefined)
  assert.equal(rows[2].imageURL,undefined)
  assert.match(rows[1].imageURL,/^\/media\/safe-[0-9a-f]{64}$/)
  assert.equal(Object.keys(batch.changes).length,1)
  const again=photoBatch(batch.state)
  const next=[photo(2),{...photo(4),imageURL:photo(2).imageURL},photo(1)]
  await again.attach(next,{},same)
  assert.equal(checked,3)
  assert.equal(next[0].imageURL,rows[1].imageURL)
  assert.equal(next[1].imageCredit,undefined)
  assert.equal(next[2].imageURL,undefined)
  assert.deepEqual(again.changes,{})
  const expired=photoBatch(again.state,Date.now()+9*86400000)
  assert.deepEqual(Object.values(expired.changes),[null])
})
test('image review failures retain text with no external URL, and suppress repeated attempts',async()=>{
  const check=async()=>{throw Error('no model')}
  const batch=photoBatch()
  const item=photo(1)
  await batch.attach([item],{},check)
  assert.equal(item.imageURL,undefined)
  assert.equal(item.imageSourceURL,undefined)
  assert.equal(item.imageCredit,undefined)
  assert.equal(item.source,'NASA')
  const next=photoBatch(batch.state)
  await next.attach([photo(1)],{},check)
  assert.equal(next.state.attempts,1)
  assert.equal(next.ids.size,0)
  assert.deepEqual(next.changes,{})
})
test('private edition forwarding only imports Firebase-confirmed payloads and recovers after a stale callback',async t=>{
  const env={NEWSMAN_ENDPOINT:databaseURL+'/v1/'+'a'.repeat(48)}
  const updatedAt=new Date().toISOString()
  const stories=Array.from({length:10},(_,i)=>({...photo(i),title:'NASA report '+i,summary:'A report.',body:'',
    topic:'科学',region:'全球',score:10-i,englishRank:i+1,publishedAt:updatedAt,ranking:{home:true},related:[]}))
  const payload=JSON.stringify(formatEdition({stories,updatedAt,lastAttemptAt:updatedAt,feedCount:1}))
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url.substring(env.NEWSMAN_ENDPOINT.length))
    if(url.endsWith('/digest.json'))return Response.json(createHash('sha256').update(payload).digest('hex'))
    if(url.endsWith('/edition.json'))return Response.json({updatedAt,payload})
    throw Error('unexpected request')
  })
  const store={importNews(rows){assert.equal(rows[0].title,'NASA report 0')}}
  assert.equal(await refreshEdition(env,store,{updatedAt,payload}),true)
  assert.deepEqual(calls,['/edition/digest.json'])
  await refreshEdition(env,store,{updatedAt,payload:payload.replace('report 0','altered text')})
  assert.deepEqual(calls,['/edition/digest.json','/edition/digest.json','/edition.json'])
})

test('opaque CDN logo cards are removed from previous editions and the story stays readable',async()=>{
  const grid=Buffer.alloc(67,248)
  for(let y=1;y<=6;y++)for(let x=2;x<=5;x++)grid[y*8+x]=200+x*y
  assert.ok(blankCard(grid))
  const photoGrid=Buffer.from(grid)
  photoGrid[56]=160
  assert.ok(!blankCard(photoGrid))
  const first=photoBatch()
  const rows=[photo(1)]
  await first.attach(rows,{},async()=>({jpeg:Buffer.from('previous card'),grid}))
  const next=photoBatch(first.state)
  const current=photo(1)
  await next.attach([current],{},async()=>assert.fail('should not re-fetch'))
  assert.equal(next.state.attempts,1)
  assert.equal(current.imageURL,undefined)
  assert.equal(current.url,rows[0].url)
  assert.equal(next.changes['photos/'+rows[0].imageURL.slice(7)],null)
})
test('resized and recompressed photos cannot represent unrelated stories',async()=>{
  const source=readFileSync(new URL('./fixtures/safe-image.jpg',import.meta.url))
  const raw=await Promise.all([720,450].map(w=>sharp(source).resize(w).jpeg({quality:w===720?92:72}).toBuffer()))
  const [a,b]=await Promise.all(raw.map(data=>thumbnail(data,{},{})))
  assert.notDeepEqual(a.jpeg,b.jpeg)
  assert.ok(duplicate(a.grid,b.grid))
  const other=await thumbnail(await sharp(source).resize(400).negate().jpeg().toBuffer(),{},{})
  assert.equal(duplicate(other.grid,a.grid),false)
  const first=photoBatch()
  await first.attach([photo(1)],{},async()=>a)
  const second=photoBatch(JSON.parse(JSON.stringify(first.state)))
  const rows=[photo(1),photo(2),photo(3)]
  await second.attach(rows,{},async(_,item)=>item.id===photo(3).id?other:b)
  assert.equal(rows.filter(x=>x.imageURL).length,2)
  assert.equal(rows[1].imageURL,undefined)
  assert.equal(second.ids.size,2)
})
test('a missing or restricted cover never reveals unreviewed media, even if the story is in Home',async()=>{
  const denied={...photo(1),url:'https://www.bbc.co.uk/news/articles/abc',source:'BBC News',
    imageRestricted:true,englishRank:1,imageURL:null}
  const missing={...denied,imageRestricted:false,englishRank:2,url:'https://www.bbc.co.uk/news/articles/def'}
  let calls=0
  const batch=photoBatch()
  await batch.attach([denied,missing],{},async()=>{throw Error('no image')},async(url,init)=>{
    assert.equal(url,missing.url)
    assert.equal(init.redirect,'manual')
    calls++
    return new Response('<meta property="og:image" content="https://ichef.bbci.co.uk/news/foo.jpg">',
      {headers:{'Content-Type':'text/html','X-Robots-Tag':'noimageindex'}})
  })
  assert.equal(calls,1)
  assert.ok(!denied.imageURL && !missing.imageURL)
})
