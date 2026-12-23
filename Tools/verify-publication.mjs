import {duplicate,thumbnail} from '../Service/edge/thumbnail.mjs'
import {attributedCover} from '../Service/feeds/covers.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'
import {validPublishedEdition} from '../Service/published.mjs'
import {buildChannels} from '../Service/feeds/channels.mjs'
import {validWire,prioritizeWire} from '../Service/feeds/wire.mjs'
import {target} from '../Service/live.mjs'
const endpoint=process.env.NEWSMAN_ENDPOINT??JSON.parse(await readFile(new URL('../.build-live/cloud/newsman-cloud.json',import.meta.url),'utf8')).endpoint
target(endpoint)
async function get(name,denied=false) {
  for(let attempt=1;attempt<=3;attempt++){
    try {
      const r=await fetch(endpoint+'/'+name+'.json',{redirect:'error',signal:AbortSignal.timeout(25000)})
      if(denied) {await r.body.cancel();assert.ok([401,403].includes(r.status));return r.status}
      if(!r.ok) {await r.body.cancel();throw Error('read failed')}
      return await r.json()
    } catch { if(attempt===3)throw Error('Failed reading '+name.split('/')[0]) }
  }
}
async function compare() {
  const edition=await get('edition')
  const feed=JSON.parse(edition.payload)
  assert.equal(edition.updatedAt,feed.updatedAt)
  assert.ok(validPublishedEdition(feed))
  assert.equal(edition.digest,createHash('sha256').update(edition.payload).digest('hex'))
  const wire=feed.wire
  const supplied=feed.stories.filter(row=>row.fullText)
  assert.ok(supplied.every(row=>row.fullText.byline&&row.fullText.licenseURL&&row.fullText.paragraphs.length))
  assert.ok(wire.every(row=>!Object.hasOwn(row,'fullText')&&!Object.hasOwn(row,'readingSources')))
  assert.ok(validWire(wire,Date.parse(feed.updatedAt)) && wire.length>0)
  assert.equal(wire.length,feed.editionStatus.wireCount)
  const scored=prioritizeWire(wire,Date.parse(feed.updatedAt))
  const prioritiesMatch=wire.every((entry,i)=>entry.priority===scored[i].priority)
  const count=priority=>wire.filter(row=>row.priority===priority).length
  assert.ok(!wire.some(row=>row.priority==='breaking' &&
    Date.parse(feed.updatedAt)-Date.parse(row.publishedAt)>=90*60000))
  assert.ok(feed.stories.every(item=>!('yes' in item || 'no' in item || 'vote' in item || 'oversight' in item)))
  const {channels}=buildChannels(feed)
  const list=Object.keys(channels)
  const counts={}
  for(let i=0;i<list.length;i+=3) {
    await Promise.all(list.slice(i,i+3).map(async key=>{
      const page=await get('channels/'+key)
      assert.ok(page && page.revision===channels[key].revision && page.payload===channels[key].payload)
      const stories=JSON.parse(page.payload)
      assert.ok(stories.every((s,j)=>s.review.safety==='passed' && /^https:\/\//.test(s.url) &&
        (!j || (!key.startsWith('topic-') && s.ranking.version===3) ||
          Date.parse(s.publishedAt)<=Date.parse(stories[j-1].publishedAt))))
      const links=new Set()
      for(const row of stories) {
        for(const url of new Set([row.url,...row.related.map(i=>i.url),...(row.readingSources??[]).map(i=>i.url)])){
          if(!key.startsWith('topic-'))assert.ok(!links.has(url))
          links.add(url)
        }
      }
      counts[key]=stories.length
    }))
  }
  assert.equal(counts.global,10)
  assert.equal(counts.english,10)
  assert.equal(list.filter(k=>k.startsWith('topic-')).reduce((n,k)=>n+counts[k],0),feed.stories.length)
  const protectedParents=await Promise.all(['channels','channels/other','photos','control'].map(k=>get(k,true)))
  const protectedEdge=await Promise.all(['edge','edge/mode','edge/lease','edge/state','edge/last'].map(k=>get(k,true)))
  const covers=feed.stories.filter(s=>s.imageURL)
  assert.equal(covers.length,feed.editionStatus.coverCount)
  assert.ok(covers.every(s=>/^\/media\/safe-[a-f0-9]{64}$/.test(s.imageURL) && s.imageCredit && /^https:\/\//.test(s.imageSourceURL)))
  const ids=[...new Set(covers.map(s=>s.imageURL.slice(7)))]
  assert.equal(ids.length,covers.length)
  assert.ok(covers.every(attributedCover))
  const english=feed.stories.filter(s=>s.englishRank)
  const homeSince=feed.editionStatus.homeSince
  const homeRefreshAfter=feed.editionStatus.homeRefreshAfter
  if(homeSince) {
    assert.equal(Date.parse(homeRefreshAfter)-Date.parse(homeSince),7200000)
    assert.ok(Date.parse(homeSince)<=Date.parse(feed.updatedAt))
    for(const list of [feed.top,english]) {
      assert.equal(list.length,10)
      assert.ok(list.every(attributedCover))
      assert.equal(new Set(list.map(row=>row.imageURL)).size,10)
    }
  }
  // File hashes alone miss syndicated photos cropped by another outlet.
  const leaders=new Set([...feed.top,...english].map(s=>s.imageURL?.slice(7)).filter(Boolean))
  const visuals=[]
  for(let i=0;i<ids.length;i+=3){
    await Promise.all(ids.slice(i,i+3).map(async id=>{
      const raw=await get('photos/'+id)
      assert.ok(typeof raw==='string' && raw.length<=6*1024*1024)
      const jpeg=Buffer.from(raw,'base64')
      assert.ok(jpeg[0]===255 && jpeg[1]===216 && 'safe-'+createHash('sha256').update(jpeg).digest('hex')===id)
      if(leaders.has(id)) {
        const {grid,square}=await thumbnail(jpeg,{}, {transforms:120})
        assert.ok(!visuals.some(v=>duplicate(grid,v.grid) || duplicate(square,v.square)), 'Repeated Home photo')
        visuals.push({grid,square})
      }
    }))
  }
  assert.equal(visuals.length,leaders.size)
  if(edition.updatedAt!==await get('edition/updatedAt'))return null
  return {checkedAt:new Date().toISOString(),updatedAt:feed.updatedAt,
    reading:feed.editionStatus.reading,
    publisherArticles:{supplied:supplied.length,paragraphs:supplied.reduce((n,row)=>n+row.fullText.paragraphs.length,0),
      credited:supplied.filter(row=>row.fullText.byline).length,excludedFromWire:true},
    wire:{count:wire.length,sources:new Set(wire.map(x=>x.source)).size,newest:wire[0].publishedAt,
      important:count('important'),breaking:count('breaking'),prioritiesMatch,
      oldest:wire.at(-1).publishedAt,distinct:true,onlyText:true,within24Hours:true,
      outsideRankedEdition:wire.filter(x=>!feed.stories.some(s=>s.id===x.id)).length},
    publisher:feed.editionStatus.publisher??'Mac', verifiedLiveSources:true, digestMatched:true, articleCoversOnly:covers.every(row=>row.imageSourceURL===row.url),
    homeSince,homeRefreshAfter,globalPhotos:feed.top.filter(attributedCover).length,englishPhotos:english.filter(attributedCover).length,
    otherPublishers:covers.filter(s=>s.imageSourceURL!==s.url).length, feeds:feed.editionStatus.feedCount,sources:feed.editionStatus.sourceCount,
    stories:feed.stories.length, photos:feed.editionStatus.coverCount, directOriginals:feed.stories.filter(i=>i.related.some(r=>r.original)).length,
    verifiedDistinctPhotos:ids.length,distinctHomeVisuals:visuals.length, matchingChannels:list.length, counts, distinctHomeLinks:true,
    homeOrder:feed.top[0]?.ranking.version===3?'trend':'date',topicsNewestFirst:true, protectedParents,protectedEdge}
}
const report=await compare() ?? await compare()
assert.ok(report)
console.log(report)
if(process.argv[2])await writeFile(process.argv[2],JSON.stringify(report,null,2)+'\n')
