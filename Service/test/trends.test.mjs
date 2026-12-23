import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {analyze} from '../trends/engine.mjs'
import {marketHour,feeds,parseSignals,refreshBoards} from '../trends/sources.mjs'
import {trendScores} from '../edge/trends.mjs'
import {rankNews,rankScreened} from '../feeds/rank.mjs'
import {articleID} from '../feeds/parse.mjs'
import {imagesRestrictedByHeaders} from '../feeds/publisher-images.mjs'
import {trendHealth} from '../edge/health.mjs'
import {photoBatch} from '../edge/photos.mjs'
import {thumbnail} from '../edge/thumbnail.mjs'
import sharp from 'sharp'
import {readFileSync} from 'node:fs'

const now=Date.parse('2026-12-22T08:00:00Z'), minute=60000
function story(i,title='Bridge opens near Ottawa',age=1){
  const url='https://www.bbc.co.uk/news/articles/story-'+i
  const date=now-age*minute
  return {url,id:articleID(url),source:'BBC News',title,summary:title,date,publishedAt:new Date(date).toISOString(),
    topic:'国际',region:'北美洲',language:'en',review:{safety:'passed',sourceStatus:'matched'}}
}
const board=(geo,terms,age=0)=>({at:now-age*minute,provider:'Google Trends',geo,region:'北美洲',hour:'03',
 rows:terms.map(label=>({label,strength:.8,related:[]}))})

test('a crawler-specific archive directive does not disable unrelated previews or mask opt-outs',()=>{
  const restricted=(value,more={})=>imagesRestrictedByHeaders(new Headers({'X-Robots-Tag':value,...more}))
  assert.equal(restricted('bingbot: noarchive'),false)
  for(const value of ['noarchive','newsman: noarchive','bingbot: noarchive, noimageindex','max-image-preview: none'])
    assert.equal(restricted(value),true)
  assert.equal(restricted('bingbot: noarchive',{'x-rights':'No republication'}),true)
})
test('the operator can distinguish fresh media from a healthy ranking service',()=>{
  const top=Array.from({length:10},(_,i)=>({englishRank:i+1,ranking:{version:3}}))
  const feed={updatedAt:new Date(now).toISOString(),top,stories:top}
  const last={updatedAt:feed.updatedAt,trends:{at:now,mode:'live',providers:{Baidu:20},markets:{CN:{at:now}}}}
  assert.ok(trendHealth(last,feed,now).healthy)
  last.trends.markets.CN.at=now-31*minute
  assert.equal(trendHealth(last,feed,now).healthy,false)
  assert.equal(trendHealth(last,feed,now).current,true)
})

test('market boards use their own clock, reject invalid times and never renew stale observations',async()=>{
  assert.equal(marketHour('US',now),'03')
  assert.equal(marketHour('JP',now),'17')
  const us=feeds.find(x=>x.key==='US')
  const xml='<rss><channel><link>'+us.url+'</link><item><title>Ottawa bridge</title><pubDate>'+
    new Date(now).toUTCString()+'</pubDate><ht:approx_traffic>10,000+</ht:approx_traffic></item></channel></rss>'
  assert.equal(parseSignals(us,xml,now).length,1)
  assert.equal(parseSignals(us,xml,now-1000).length,0)
  assert.equal(parseSignals(us,xml,now+12*60*minute).length,0)
  assert.equal(parseSignals(us,xml.replace('geo=US','geo=CA'),now).length,0)
  const previous={US:board('US',['Ottawa bridge'],20),CA:board('CA',['Ottawa bridge'],31)}
  const loaded=await refreshBoards(previous,now,async()=>new Response('',{status:503}))
  assert.deepEqual(loaded,{US:previous.US})
})

test('search matches count distinct markets, exclude generic terms and keep platform momentum separate',()=>{
  const rows=[story(1),story(2,'China government faces election'),story(3,'Trains running again near Boston')]
  const boards={US:board('US',['Ottawa bridge','Ottawa','China','government']),CA:board('CA',['Ottawa bridge']),
    FR:board('FR',['Ottawa bridge'],33),social:{...board(undefined,['Trains running again near Boston']),provider:'Bluesky'}}
  const report=analyze(rows,boards,{},now)
  const signal=i=>report.rankings.find(r=>r.id===rows[i].id)
  assert.equal(signal(0).searchMarkets,2)
  assert.equal(signal(1).searchMarkets,0)
  assert.equal(signal(2).searchMarkets,0)
  assert.equal(signal(2).trendPlatforms,1)
  assert.ok(signal(0).boost>signal(1).boost)
  assert.equal(report.summary.regions['北美洲'].last15,3)
  assert.equal(report.summary.providers['Google Trends'],5)
})

test('copies, duplicate links, event regions and observation windows are counted independently',()=>{
  const a=story(1,'Ferry service resumes near Lisbon after heavy floods',6)
  const b={...story(2,a.title,5),source:'Desk B'}
  const c={...story(3,'Lisbon ferry service resumes as heavy floods retreat',4),source:'Desk C'}
  const extra=story(4,'Paris museum displays painting',40)
  const other=story(5,'Village in Uganda receives award',95)
  const first=analyze([a,a,b,extra,other],{},{},now)
  const next=analyze([a,b,c,extra,other],{},{},now)
  assert.equal(first.summary.candidates,4)
  assert.deepEqual(next.summary.regions['北美洲'],{last15:1,previous45:1,last6h:3})
  assert.ok(next.rankings.find(x=>x.id===a.id).boost>first.rankings.find(x=>x.id===a.id).boost)
})

test('adaptive weights use delayed independent coverage, stay bounded and never relearn a cohort',()=>{
  const base=story(1),other={...story(2,'Bridge near Ottawa opens to traffic',-4),source:'Other'}
  const features={search:1,network:0,regional:0,coverage:0}
  const state={model:{samples:80,positives:7,outcomes:{search:{hits:12,total:16}},
    cohorts:[{at:now,items:[[base.id,features,[base.source]]]}]}}
  const rows=[base,other]
  const a=analyze(rows,{},state,now+29*minute)
  assert.equal(a.summary.observations,80)
  const b=analyze(rows,{},state,now+31*minute)
  assert.equal(b.summary.observations,81)
  assert.ok(state.model.positives>7)
  assert.ok(b.summary.weights.search>1 && b.summary.weights.search<=1.15)
  const c=analyze(rows,{},state,now+32*minute)
  assert.equal(c.summary.observations,b.summary.observations)
})

test('RPC only sends allowlisted public fields, never imports forged scores and fails open to media order',async()=>{
  const a={...story(1),token:'private',images:['private'],reader:'private'}
  const rows=[a,{...story(2),source:'Untrusted'},{...story(3),kind:'creator'}]
  const remote=async data=>{
    assert.equal(data.length,1)
    assert.ok(!JSON.stringify(data).includes('private'))
    return analyze(data,{},{},now)
  }
  const live=await trendScores(rows,{TRENDS:{rank:remote}},now)
  assert.equal(live.summary.mode,'live')
  assert.equal(live.scores.size,1)
  for(const rank of [()=>new Promise(()=>{}),()=>{throw Error('offline')},async data=>{
    const res=await remote(data)
    res.rankings[0].boost=Infinity
    return res
  }]){
    const offline=await trendScores(rows,{TRENDS:{rank}},now,10)
    assert.equal(offline.summary.mode,'media-only')
    assert.equal(offline.scores.size,0)
  }
})

test('v3 retains heat order after screening while aging, corrections and media diversity remain mandatory',()=>{
  const titles=['Athens markets','Rome elections','Seoul airport','Ottawa bridge','Fuel prices','Sydney rail',
    'Lisbon wind','Brussels budget','Lagos flights','Santiago murals','Shanghai towers','Tokyo gardens','Hawaii cruise',
    'Hanoi ferry','Beirut ceremony','Milan football']
  const rows=titles.map((title,i)=>({...story(i,title,i),source:'Desk '+i}))
  const old={...story(50,'Stale notice',1450),source:'Old'}
  const signals=new Map([rows[9],old].map(x=>[x.id,{trendBoost:35,searchMarkets:3,trendPlatforms:1}]))
  const ranked=rankScreened(rankNews([...rows,old],now,160,signals),now)
  assert.equal(ranked[0].id,rows[9].id)
  assert.equal(ranked[0].englishRank,1)
  assert.equal(ranked[0].ranking.searchMarkets,3)
  assert.ok(!ranked.find(x=>x.id===old.id).ranking.home)
  ranked[0].correction={verdict:'no'}
  const next=rankScreened(ranked,now)
  assert.ok(!next.find(x=>x.id===rows[9].id).englishRank)
  assert.equal(next.filter(x=>x.englishRank).length,10)
})

test('all ten Home pages are checked, attributions persist across editions and later restrictions win',async()=>{
  const rows=Array.from({length:10},(_,i)=>({...story(i),englishRank:i+1}))
  const source=structuredClone(rows)
  let calls=0
  const request=async url=>{
    calls++
    return new Response('<meta property="og:image" content="https://ichef.bbci.co.uk/news/'+url.split('/').at(-1)+'.jpg">',
      {headers:{'content-type':'text/html'}})
  }
  const approve=async(_,row)=>({jpeg:Buffer.from('approved-'+row.id)})
  const batch=photoBatch({},now)
  await batch.attach(rows,{},approve,request)
  assert.equal(calls,10)
  assert.equal(batch.ids.size,10)
  assert.ok(rows.every(x=>x.imageSourceURL===x.url&&x.imageCredit===x.source))
  source[1].imageRestricted=true
  const repeat=photoBatch(batch.state,now+2*minute)
  await repeat.attach(source,{},approve,request)
  assert.equal(calls,10)
  assert.equal(repeat.ids.size,9)
  assert.ok(!source[1].imageURL)
})

test('multi-language corroboration keeps one story and preserves the illustrated source as a unit',()=>{
  const a={...story(1,'伊朗宣称飞弹攻击美军爱国者阵地 科威特发出警报',1),language:'zh'}
  const b={...story(2,'Iran’s IRGC reports US Patriot missile attack in Kuwait',2),source:'Desk B'}
  const other={...story(3,'Kuwait will expand US trade talks with Iran',1),source:'Desk C'}
  const ranked=rankNews([a,b,other],now,160,new Map())
  assert.equal(ranked.length,2)
  assert.equal(ranked.find(x=>x.id===b.id).related[0].url,a.url)
  const same={...story(4,'New museum opens to public near Oslo',1),source:'Desk 1'}
  const pic={...story(5,'New museum opens to public near Oslo',3),source:'Desk 2'}
  Object.assign(pic,{imageURL:'https://static.example/image.jpg',imageSourceURL:pic.url,imageCredit:pic.source})
  const [lead]=rankNews([same,pic],now,160,new Map())
  assert.equal(lead.id,pic.id)
  assert.equal(lead.url,lead.imageSourceURL)
  assert.equal(lead.related[0].url,same.url)
})

test('a promotional appeal cannot displace a current hard news report',()=>{
  const rows=[story(1,'Our readers donate to our charity appeal',1),story(2,'Central bank revises inflation forecast',12)]
  assert.equal(rankNews(rows,now,160,new Map())[0].id,rows[1].id)
})

test('large JPEG retains composition and does not spend a transformation on ordinary Home photos',async()=>{
  const photo=readFileSync(new URL('./fixtures/safe-image.jpg',import.meta.url))
  const big=await sharp(photo).resize(1800,1000).jpeg().toBuffer()
  const result=await thumbnail(big,{}, {transforms:120})
  const meta=await sharp(result.jpeg).metadata()
  assert.ok(meta.width>=900 && meta.width<=1080)
  assert.ok(Math.abs(meta.width/meta.height-1.8)<.01)
  assert.equal(meta.exif,undefined)
})

test('temporary failures retry the next cycle but a known logo is not fetched again',async()=>{
  const rows=()=>[1,2].map(i=>{
    const item=story(i)
    return {...item,imageCredit:item.source,imageURL:'https://ichef.bbci.co.uk/news/story-'+i+'.jpg',
      imageSourceURL:item.url,englishRank:i}
  })
  const initial=photoBatch({},now)
  await initial.attach(rows(),{},async(_,row)=>{
    if(row.englishRank===1)throw Object.assign(Error('Logo'),{code:'GENERIC_PREVIEW'})
    throw Error('Temporary timeout')
  },async()=>new Response(null,{status:404}))
  const next=photoBatch(initial.state,now+2*minute)
  const seen=[]
  await next.attach(rows(),{},async(_,row)=>{
    seen.push(row.englishRank)
    return {jpeg:Buffer.from('approved')}
  })
  assert.deepEqual(seen,[2])
  assert.equal(next.ids.size,1)
})
