import test from 'node:test'
import assert from 'node:assert/strict'
import {Store} from '../store.mjs'
import {validPublishedEdition} from '../published.mjs'
import {formatEdition} from '../edition.mjs'
import {articleID} from '../feeds/parse.mjs'
import {primaryPage,validReadingSources,reference} from '../feeds/reading.mjs'
import {buildChannels} from '../feeds/channels.mjs'
import {planReading} from '../edge/coverage.mjs'
import {probe} from '../edge/probe.mjs'
import {prepareHome,holdMs,snapshot} from '../edge/front.mjs'
import {photoBatch} from '../edge/photos.mjs'

const now=Date.now()-3000
const iso=n=>new Date(n).toISOString()
const title='Fed cuts interest rates by 25 basis points'
const address='https://www.straitstimes.com/world/interest-rates'
const alternate={source:'The Straits Times',title,publishedAt:iso(now-45000),date:now-45000,url:address,id:articleID(address)}
const ok={paragraphs:7,characters:1440}
const fixture=()=>[title,...'climate orchestra museum health university summit satellite football energy basketball exhibition'.split(' ')].map((name,index)=>{
  const url='https://www.bbc.co.uk/news/articles/article'+index
  return {url,id:articleID(url),title:index?name+' '+String.fromCharCode(97+index).repeat(5):name,body:'',summary:'Reported by the newsroom.',
    date:now-60000,publishedAt:iso(now-60000),related:[],source:'BBC News',region:'全球',topic:'国际',score:12-index,
    review:{safety:'passed',sourceStatus:'matched',status:'uncertain'},ranking:{version:3,home:index<10},
    ...(index<10&&{englishRank:index+1}),imageURL:'https://ichef.bbci.co.uk/news/edition'+index+'img.jpg',
    imageCredit:'BBC News',imageSourceURL:url}
})
const check=async pages=>pages.map(p=>p.url.endsWith('article0')?null:ok)
const read=(stories,candidates=[alternate],overrides={})=>planReading({stories,candidates,check,now,holdMs,...overrides})
const publish=stories=>formatEdition({stories,updatedAt:iso(now),lastAttemptAt:iso(now-1),feedCount:12})
const photos=(prior,at=now)=>{
  const b=photoBatch(prior,at), original=b.attach
  b.attach=(rows,env,_,__,extra)=>original(rows,env,async(_,r)=>({jpeg:Buffer.from(r.url)}),async()=>new Response('',{status:403}),extra)
  return b
}
test('limited pages receive only a direct same-event link. A missing export cannot certify the lead',async()=>{
  const rows=fixture(),row=rows[0]
  const reading=await read(rows)
  assert.deepEqual(row.readingSources,[reference(alternate)])
  assert.ok(reading.ready(row))
  const edition=publish(rows)
  assert.ok(validPublishedEdition(edition))
  assert.ok(edition.top.every(reading.exported))
  assert.ok(!reading.exported({...row,readingSources:undefined}))
  const changes=buildChannels(edition).channels
  for(const name of ['global','english','topic-world']){
    const list=JSON.parse(changes[name].payload)
    assert.deepEqual(list.find(s=>s.id===row.id).readingSources,row.readingSources)
  }
  assert.equal(edition.top[0].source,'BBC News')
  assert.ok(!JSON.stringify(reading.checks).includes('https'))
  const inconsistent=JSON.parse(JSON.stringify(edition))
  delete inconsistent.top[0].readingSources
  assert.ok(!validPublishedEdition(inconsistent))
})
test('no transitive matches, redirects, personal accounts, opposite actions or inaccurate credits',async()=>{
  const ref=reference(alternate),row=fixture()[0]
  for(const mod of [{title:'Fed raises interest rates by 25 basis points'},{title:'Fed cuts interest rates by 50 basis points'},
    {url:'https://www.straitstimes.com.evil.example/world/a'},{source:'BBC News'},{token:'private'},
    {url:'https://www.straitstimes.com/redirect?url=abc'},{url:'https://www.straitstimes.com/profile/name'},
    {publishedAt:iso(now+1)},{publishedAt:iso(now-14*3600000)}]){
    const bad={...row,readingSources:[{...ref,...mod}]}
    assert.ok(!validReadingSources(bad,now))
  }
  for(const mod of [{submittedBy:'user'},{kind:'original'},{originalID:'invalid'},{review:{safety:'passed',sourceStatus:'unverified'}}])
    assert.ok(!primaryPage({...row,...mod}))
  for(const extra of [{kind:'original'},{title:'Fed hikes interest rates by 25 basis points'},{imageRestricted:true}]){
    const readout=await read([row],[{...alternate,...extra}])
    assert.equal(row.readingSources,undefined)
    assert.equal(readout.ready(row),false)
  }
})
test('an unreachable alternate cannot pass. A cache entry cannot be reused for a changed report or forever',async()=>{
  const rows=fixture(),r=await read(rows)
  const previous={since:iso(now),checks:r.checks,rows:[rows[0]]}
  const none=async pages=>pages.map(()=>null)
  const cache=await read(rows,[alternate],{previous,check:none,now:now+1000})
  assert.ok(cache.ready(rows[0]))
  const changed=await read(rows,[{...alternate,title:'Consumer debt records rise in winter'}],{previous,check:none,now:now+1000})
  assert.ok(!changed.ready(rows[0]))
  const stale=await read(rows,[alternate],{previous,check:none,now:now+26*60000})
  assert.ok(!stale.ready(rows[0]))
  assert.equal(rows[0].readingSources,undefined)
})
test('public story import, saved and detail pages preserve credits, hide reports and drop retired routes',async t=>{
  const rows=fixture()
  const donor={...rows.at(-1),...alternate}
  rows[rows.length-1]=donor
  await read(rows)
  const db=new Store(':memory:')
  t.after(()=>db.close())
  const reader=db.identify('Bearer '+db.session().token)
  db.importNews(publish(rows).stories,iso(now),null,[])
  const id=rows[0].id
  const views=()=>[db.feed(reader).top[0],db.savedStories(reader,[id]).get(id),db.story(reader,id)]
  for(const item of views())assert.deepEqual(item.readingSources,[reference(donor)])
  db.report(reader,donor.id,'Do not show this story')
  for(const item of views())assert.ok(!item.readingSources)
  db.importNews(rows.slice(1),iso(now+1),null,[])
  const viewer=db.identify('Bearer '+db.session().token)
  assert.ok(!db.story(viewer,id).readingSources)
})
test('a missing article changes only its own slot during the two-hour hold and leaves general news accessible',async()=>{
  const stories=fixture(), batch=photos()
  const initial=await prepareHome({stories,photos:batch,candidates:[],now})
  const previous=snapshot({stories:initial.items,editionStatus:{homeSince:iso(now)}})
  const next=fixture()
  const reading=await read(next,[],{previous})
  const prepared=await prepareHome({stories:next,previous,candidates:[],photos:photos(batch.state,now+1000),now:now+1000,reading})
  const global=prepared.items.filter(s=>s.ranking.home)
  assert.equal(global.length,10)
  assert.ok(global.every(reading.exported))
  assert.deepEqual(global.slice(1).map(s=>s.id),previous.rows.slice(1).map(s=>s.id))
  assert.ok(prepared.items.some(s=>s.id===previous.rows[0].id&&!s.ranking.home))
  assert.equal(new Set(global.map(s=>s.imageURL)).size,10)
  const few=fixture().slice(0,10)
  await assert.rejects(prepareHome({stories:few,candidates:[],photos:photos(),now,reading:await read(few,[])}),/No complete/)
})
test('page checks never send HTML or text to the collector and reject teasers, wrong pages, restrictions and redirects',async()=>{
  const page=primaryPage(fixture()[0])
  const content=Array.from({length:5},(_,n)=>'<p>Section '+n+' covers the monetary policy committee decision. Market participants are still reviewing the announcement and the new forecast published this evening.</p>').join('')
  const html=(body=content,h=title)=>'<html><head><title>'+h+'</title></head><body><article><h1>'+h+'</h1>'+body+'</article></body></html>'
  const parse=(data,extra={},status=200)=>probe(page,async (url,opts)=>{
    assert.equal(url,page.url)
    assert.equal(opts.redirect,'manual')
    assert.equal(opts.headers.Authorization,undefined)
    return new Response(data,{status,headers:{'Content-Type':'text/html; charset=utf-8',...extra}})
  })
  const r=await parse(html(),{'X-Robots-Tag':'googlebot: noarchive'})
  assert.deepEqual(Object.keys(r),['paragraphs','characters'])
  assert.equal(r.paragraphs,5)
  for(const result of [await parse(html('<p>First sentence.</p>')),await parse(html(content+'<p>Subscribe to continue reading</p>')),
    await parse(html(content,'Home page')),await parse(html(),{'X-Robots-Tag':'nosnippet'}),
    await parse(html(),{},302),await parse(html(),{},403),await parse(html().slice(0,-20))])assert.equal(result,null)
})
test('the detached reader keeps all sections of one article and validates the ending before attribution',async()=>{
  const page=primaryPage(fixture()[0])
  const intro=Array.from({length:5},(_,i)=>'Paragraph '+i+' covers the latest interest rate decision. The central bank released its revised economic projections alongside the minutes from the meeting.')
  const closing='The vote was unanimous.'
  const credit='Source: Monetary Policy Committee'
  const read=(last,extra='')=>{
    const section=lines=>'<section itemprop="articleBody">'+lines.map(s=>'<p>'+s+'</p>').join('')+'</section>'
    const html='<html><body><article><h1>'+page.title+'</h1>'+section(intro.slice(0,2))+
      '<aside>Related stories</aside>'+section(intro.slice(2))+section([last])+extra+section([credit])+'</article></body></html>'
    return probe(page,async()=>new Response(html,{headers:{'Content-Type':'text/html'}}))
  }
  assert.deepEqual(await read(closing),{paragraphs:7,characters:[...intro,closing,credit].join('').length})
  const table='<table><tr><td>Change</td><td>+1.2%</td><td>0</td></tr></table>'
  const withTable=await read(closing,'<section itemprop="articleBody">'+table+'</section>')
  assert.deepEqual(withTable,{paragraphs:8,characters:[...intro,closing,'Change | +1.2% | 0',credit].join('').length})
  for(const suffix of ['The vote was…','Sign in to continue reading','The vote was inconclusive'])
    assert.equal(await read(suffix),null)
})
test('the article heading overrides stale social metadata for changed amounts, direction and negation',async()=>{
  const page=primaryPage(fixture()[0])
  const content=Array.from({length:5},(_,n)=>'<p>Section '+n+' covers the committee decision. Market participants are still reading the announcement and the new forecast released at the meeting this evening.</p>').join('')
  for(const h of ['Fed raises interest rates by 25 basis points','Fed cuts interest rates by 50 basis points','Fed does not cut interest rates by 25 basis points']){
    const html='<html><head><title>'+title+'</title></head><body><article><h1>'+h+'</h1>'+content+'</article></body></html>'
    assert.equal(await probe(page,async()=>new Response(html,{headers:{'Content-Type':'text/html'}})),null)
  }
})
test('old success cannot qualify a held URL after a publisher changes its headline',async()=>{
  const rows=fixture()
  const initial=await read(rows,[],{check:async batch=>batch.map(()=>ok)})
  const previous={since:iso(now),checks:initial.checks,rows:[rows[0]]}
  const changed={...rows[0],title:'Fed raises interest rates by 50 basis points'}
  const revised=await read([changed],[changed],{previous,check:async batch=>batch.map(()=>null),now:now+5000})
  assert.equal(revised.ready(rows[0]),false)
  assert.equal(revised.ready(changed),false)
})

test('early reading checks reserve space for timely cross-market signals under the existing limit',async()=>{
  const rows=fixture()
  const held=rows[1]
  const hot=rows.at(-1),expired=rows.at(-2),single=rows.at(-3)
  for(const item of [hot,expired,single])Object.assign(item.ranking,{searchMarkets:2,trendBoost:18})
  expired.publishedAt=iso(now-121*60000)
  single.ranking.searchMarkets=1
  const examined=[]
  const reading=await read(rows,[],{previous:{rows:[held],since:iso(now-10*60000)},
    check:async pages=>{examined.push(...pages.map(p=>p.url));return pages.map(()=>ok)}})
  assert.equal(examined[0],held.url)
  assert.equal(examined[1],hot.url)
  assert.ok(!examined.includes(expired.url) && !examined.includes(single.url))
  assert.ok(reading.ready(hot))
  assert.equal(reading.stats.examined,4)
})
