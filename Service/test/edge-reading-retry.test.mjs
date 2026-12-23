import test from 'node:test'
import assert from 'node:assert/strict'
import {run} from '../edge/publisher.mjs'
import {planReading} from '../edge/coverage.mjs'
import {prepareHome,holdMs,completeFront} from '../edge/front.mjs'
import {articleID} from '../feeds/parse.mjs'

const iso=n=>new Date(n).toISOString()
const key=n=>n.toString(16).padStart(64,'0')
const topics='vessel tournament bourse telephone electricity climate summit ministry central semiconductor festival vaccination sports hospital museum'.split(' ')
function articles(){
  return Array.from({length:96},(_,i)=>{
    const url='https://www.bbc.co.uk/news/articles/retry'+i
    return {url,id:articleID(url),title:(topics[i%topics.length]+' '+String.fromCharCode(97+i%15).repeat(5)+' '+i),
      source:'BBC News',region:'全球',topic:'国际',summary:'A report on new developments.',related:[],
      publishedAt:iso(Date.now()-100000-i),ranking:{version:3,home:i<10},...(i<10&&{englishRank:i+1}),
      review:{safety:'passed',sourceStatus:'matched'},imageCredit:'BBC News',imageSourceURL:url,
      imageURL:'https://ichef.bbci.co.uk/news/retry'+i+'img.jpg',imageAlternatives:['not reviewed']}
  })
}
function fixture(){
  const cache=new Map(),items={'edge/mode':'active'}
  const storage={get:k=>cache.get(k),put:(k,v)=>cache.set(k,structuredClone(v)),delete:k=>cache.delete(k)}
  const db={get:k=>items[k],put:(k,v)=>{items[k]=v},readTag:k=>({etag:'v',value:items[k]}),
    cas:(k,tag,v)=>{items[k]=v;return true},patch:change=>{Object.assign(items,change);items['edition/updatedAt']=change.edition.updatedAt}}
  function seed(version=iso(Date.now()-holdMs-10000)){
    items['edition/updatedAt']=version
    const prior={updatedAt:version,stories:[],editionStatus:{homeSince:version}}
    items.edition={updatedAt:version,payload:JSON.stringify(prior)}
    return version
  }
  const prior=seed()
  const publish=(collector,opts)=>run({db,storage,role:'primary',trigger:'cron',collector,...opts})
  const fail=(checks,opts)=>assert.rejects(publish(async({onReadingFailure})=>{
    await onReadingFailure(checks)
    throw Error('No complete reviewed front page')
  },opts),/failed at collect/)
  const read=async()=>{
    let previous
    await assert.rejects(publish(async({previousHome})=>{previous=previousHome;throw Error()}),/failed at collect/)
    return previous.checks
  }
  return {cache,items,seed,prior,publish,fail,read}
}

test('a failed 48-page rotation reaches the next 48 reports and spends no photo checks on rejected leads',async()=>{
  const f=fixture(),runs=[]
  const collector=async({previousHome,photos,onReadingFailure})=>{
    const stories=articles(),pages=[],images=[]
    const reading=await planReading({stories,candidates:[],previous:previousHome,holdMs,check:async batch=>batch.map(({url})=>{
      pages.push(url)
      const i=stories.findIndex(r=>r.url===url)
      return i<5||i>=50&&i<55?{paragraphs:6,characters:1300}:null
    })})
    const attach=photos.attach
    photos.attach=(rows,env,_,__,extra)=>attach(rows,env,async(_,r)=>{
      images.push(r.url)
      return {jpeg:Buffer.from(r.url)}
    },async()=>new Response('',{status:403}),extra)
    runs.push({pages,images,stories,reading})
    const {items}=await prepareHome({stories,candidates:[],photos,previous:previousHome,reading}).catch(async error=>{
      await onReadingFailure(reading.checks)
      throw error
    })
    const top=items.filter(r=>r.ranking.home)
    const {id,url,source,title,summary,topic,region,publishedAt}=items[0]
    return {stories:items,top,updatedAt:iso(Date.now()),wire:[{id,url,source,title,summary,topic,region,publishedAt}],
      editionStatus:{feedCount:10,sourceCount:8,wireCount:1}}
  }
  await assert.rejects(f.publish(collector),/failed at collect/)
  assert.equal(f.items['edition/updatedAt'],f.prior)
  assert.equal(f.items['edge/state'],undefined)
  assert.equal(f.items['edge/lease'],null)
  assert.equal(runs[0].reading.stats.passed,5)
  assert.equal(runs[0].images.length,5)
  for(const row of runs[0].stories.slice(5,10)){
    assert.equal(row.imageURL,undefined)
    assert.equal(row.imageAlternatives,undefined)
  }
  const result=await f.publish(collector)
  assert.equal(result.status,'published')
  assert.equal(runs[1].reading.stats.cached,48)
  assert.equal(new Set(runs.flatMap(r=>r.pages)).size,96)
  const {top}=JSON.parse(result.publication.payload)
  assert.ok(completeFront(top)&&top.every(runs[1].reading.exported))
  assert.doesNotMatch(result.publication.payload,/readingRetry|readingChecks/)
  assert.deepEqual([...f.cache.keys()],['editionState'])
})

test('only fresh, narrowly scoped verdicts and canonical public links survive for this version',async()=>{
  const f=fixture(),now=Date.now(),link='https://x.com/elonmusk/status/2000000000000000000'
  const yes={at:now-23000,ok:true},no={at:now-25000,ok:false}
  await f.fail({[key(1)]:{...yes,html:'private',figureLinks:[link,link+'?token=private','https://example.com/',null]},
    [key(2)]:{...no,figureLinks:[link]},bad:yes,[key(3)]:{ok:'true',at:now},[key(4)]:{at:now+60000,ok:true},
    [key(5)]:{at:now-25*60000,ok:true},[key(6)]:{at:now-12*60000,ok:false}})
  const expected={[key(1)]:{...yes,figureLinks:[link]},[key(2)]:no}
  assert.deepEqual(await f.read(),expected)
  assert.doesNotMatch(JSON.stringify(f.items),/private|x\.com/)
  await f.fail(expected)
  assert.deepEqual(await f.read(),expected)
  const saved=f.cache.get('readingRetry')
  saved.checks[key(1)].at=now-25*60000
  saved.checks[key(2)].at=now-12*60000
  assert.equal(await f.read(),undefined)
  assert.equal(f.cache.size,0)
  await f.fail(expected)
  f.seed(iso(now-300000))
  assert.equal(await f.read(),undefined)
  assert.equal(f.cache.size,0)
})

test('failed probes stay bounded and a missing or unavailable local store does not block retry',async()=>{
  const f=fixture(),value={at:Date.now(),ok:true,
    figureLinks:Array.from({length:8},(_,i)=>'https://x.com/elonmusk/status/200000000000000000'+i)}
  const checks=Object.fromEntries(Array.from({length:600},(_,i)=>[key(i),value]))
  const unavailable=()=>{throw Error('offline')}
  for(const storage of [undefined,{get:unavailable,put:unavailable}]){
    await f.fail(checks,{storage})
    assert.equal(f.cache.size,0)
    assert.equal(f.items['edge/lease'],null)
  }
  await f.fail(checks)
  const rows=await f.read()
  assert.equal(Object.keys(rows).length,512)
  assert.ok(Buffer.byteLength(JSON.stringify(rows))<100000)
})
