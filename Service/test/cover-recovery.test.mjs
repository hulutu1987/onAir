import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import sharp from 'sharp'
import {photoBatch,checkPhoto} from '../edge/photos.mjs'
import {installWebP} from '../edge/webp.mjs'
import {thumbnail} from '../edge/thumbnail.mjs'
import {articleID} from '../feeds/parse.mjs'

const requireEdge=createRequire(new URL('../edge/package.json',import.meta.url))
const example=readFileSync(new URL('fixtures/safe-image.jpg',import.meta.url))
const stamp=Date.parse('2026-11-05T16:00:00Z')
const url=n=>'https://ichef.bbci.co.uk/news/photos/news'+n+'.jpg'
const mark=n=>'<meta property="og:image" content="'+url(n)+'">'
const page=(tags,headers)=>new Response(tags,{headers:{'Content-Type':'text/html',...headers}})
const story=(n,photo)=> {
  const link='https://www.bbc.co.uk/news/articles/abc1234'+n
  return {id:articleID(link),url:link,source:'BBC News',englishRank:n,title:'The latest space programme',summary:'Lunar expedition begins.',
    review:{safety:'passed',sourceStatus:'matched'},...(photo&&{imageURL:photo,imageCredit:'BBC News',imageSourceURL:link})}
}
const screen=async(_,row)=>({jpeg:Buffer.from(row.imageURL)})

test('first OG duplicate, feed duplicate and perceptual duplicate all try another image of that story',async()=>{
  const rows=[story(1,url(1)),story(2,url(1)),story(3),story(4)]
  const batch=photoBatch({},stamp)
  const approved=[]
  await batch.attach(rows,{},async(_,s)=>{
    approved.push(s.imageURL)
    const jpeg=Buffer.from(s.imageURL)
    const same=s.imageURL===url(1)||s.imageURL===url(44)
    return {jpeg,grid:same?Buffer.from(Array.from({length:67},(_,i)=>i*2)):undefined}
  },async target=>{
    const num=Number(target.at(-1))
    return page(mark(num===4?44:1)+'<meta name="twitter:image" content="'+url(num)+'">')
  })
  assert.equal(batch.ids.size,4)
  assert.equal(new Set(rows.map(s=>s.imageURL)).size,4)
  assert.equal(batch.state.last.duplicates,1)
  assert.equal(approved.filter(u=>u===url(1)).length,1)
  assert.ok(rows.every(r=>r.imageSourceURL===r.url && r.imageCredit===r.source))
})

test('a former top story regains its reviewed cover only if the original still lists it',async()=>{
  const initial=photoBatch({},stamp)
  const first=story(1)
  await initial.attach([first],{},screen,async()=>page(mark(1)))
  assert.ok(first.imageURL)
  for(const [html,expected] of [[mark(1),true],[mark(2),false],[mark(1)+'<meta name="robots" content="noimageindex">',false]]){
    const next=photoBatch(structuredClone(initial.state),stamp+16*60000)
    const row=story(1)
    delete row.englishRank
    await next.attach([row],{},async()=>assert.fail('no new background screening'),async()=>page(html))
    assert.equal(row.imageURL,expected?first.imageURL:undefined)
    assert.equal(next.state.last.attempted,0)
  }
})

test('publisher preview fallback requires the correct verified social account, original and rights',async()=>{
  const ref='https://www.theguardian.com/world/2026/may/20/space-report'
  const link='https://bsky.app/profile/theguardian.com/post/3n5b2ocbl232b'
  const asset='https://i.guim.co.uk/img/media/0123456789abcdef0123456789abcdef01234567/0_0_2048_1152/master/2048.jpg?width=1200&s=aaaa1111bbbb2222cccc3333dddd4444'
  for(const denied of ['none','wrong','blocked','no-original']){
    const row={...story(1),id:articleID(link),source:'The Guardian',platform:'Bluesky',url:link,
      handle:'@theguardian.com',imageRestricted:denied==='blocked',
      related:[{original:denied!=='no-original',source:'The Guardian',url:denied==='wrong'?ref.replace('theguardian','example'):ref}]}
    const requests=[]
    await photoBatch({},stamp).attach([row],{},screen,async href=>{
      requests.push(href)
      return page('<meta property="og:image" content="'+asset+'">')
    })
    assert.deepEqual(requests,denied==='none'?[ref]:[])
    assert.equal(Boolean(row.imageURL),denied==='none')
    if(row.imageURL)assert.equal(row.imageSourceURL,link)
  }
})

test('static WebP remains reviewable at the transform limit, animated and malformed files fail closed',async()=>{
  installWebP(new WebAssembly.Module(readFileSync(requireEdge.resolve('@jsquash/webp/codec/dec/webp_dec.wasm'))))
  for(const lossless of [false,true]){
    const bytes=await sharp(example).resize(640,360).webp({lossless}).toBuffer()
    const state={transforms:120}
    const result=await thumbnail(bytes,{},state)
    const m=await sharp(result.jpeg).metadata()
    assert.deepEqual([m.format,m.width,m.height,state.transforms],['jpeg',640,360,120])
    assert.equal(result.grid.length,67)
    const invalid=Buffer.from(bytes)
    invalid.writeUInt32LE(0xffffffff,16)
    await assert.rejects(thumbnail(invalid,{},state))
  }
  const frames=Buffer.from('524946460c00000057454250414e494d00000000','hex')
  await assert.rejects(thumbnail(frames,{},{transforms:120}))
})

test('unusable downloads do not spend AI calls, JPEG negotiation and review are mandatory',async t=>{
  const row=story(1,url(1))
  const state={attempts:0,transforms:120}
  let response=()=>new Response('',{status:404})
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,row.imageURL)
    assert.equal(opts.headers.Accept,'image/jpeg')
    assert.equal(opts.redirect,'manual')
    return response()
  })
  await assert.rejects(checkPhoto({},row,state))
  assert.equal(state.attempts,0)
  response=()=>new Response(example,{headers:{'content-type':'image/jpeg'}})
  await assert.rejects(checkPhoto({AI:{run:async()=>({})}},row,state))
  assert.equal(state.attempts,1)
})

test('a centre-cropped copy does not reappear under a different URL or on a later edition',async()=>{
  const wide=await sharp(example).resize(800,450).jpeg().toBuffer()
  const crop=await sharp(wide).resize(450,450,{fit:'cover',position:'centre'}).jpeg({quality:74}).toBuffer()
  const [original,square]=await Promise.all([wide,crop].map(bytes=>thumbnail(bytes,{},{})))
  const first=photoBatch({},stamp)
  await first.attach([story(1,url(1))],{},async()=>original)
  const later=photoBatch(JSON.parse(JSON.stringify(first.state)),stamp+120000)
  const items=[story(1,url(1)),story(2,url(2))]
  await later.attach(items,{},async()=>square,async()=>new Response(null,{status:404}))
  assert.equal(later.ids.size,1)
  assert.equal(later.state.last.duplicates,1)
  assert.equal(items[1].imageURL,undefined)
})

test('an offset crop with a station bug is detected even if the centre square is different',async()=>{
  const base=await sharp(example).resize(800,500).jpeg().toBuffer()
  const feed=await sharp(base).extract({left:0,top:0,width:800,height:430}).jpeg().toBuffer()
  const other=await sharp(base).extract({left:0,top:42,width:800,height:430})
    .composite([{input:{create:{width:128,height:22,channels:3,background:'white'}},top:384,left:19}])
    .jpeg({quality:71}).toBuffer()
  const [a,b]=await Promise.all([feed,other].map(bytes=>thumbnail(bytes,{},{})))
  const first=photoBatch({},stamp)
  await first.attach([story(1,url(1)),story(2,url(2))],{},async(_,row)=>row.englishRank===1?a:b)
  assert.equal(first.ids.size,1)
  assert.equal(first.state.last.duplicates,1)
})
