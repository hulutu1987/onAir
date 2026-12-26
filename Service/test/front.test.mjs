import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {articleID} from '../feeds/parse.mjs'
import {attributedCover,uniqueCovers} from '../feeds/covers.mjs'
import {buildChannels} from '../feeds/channels.mjs'
import {prepareHome,snapshot,holdMs,completeFront} from '../edge/front.mjs'
import {photoBatch} from '../edge/photos.mjs'
import {picturedLeads} from '../feeds/rank.mjs'
import {Store} from '../store.mjs'
const now=Date.parse('2026-12-21T14:27:51.090Z')
const stamp=n=>new Date(n).toISOString()
const stories=(version=0)=>'vessel tournament bourse telephone electricity climate summit ministry central semiconductor festival vaccination sports hospital'.split(' ').map((title,i)=>{
  const url='https://www.bbc.co.uk/news/articles/'+version+'story'+i
  return {id:articleID(url),url,title:title+' '+String.fromCharCode(97+i).repeat(5),source:'BBC News',summary:'Published text',
    topic:'国际',region:'全球',publishedAt:stamp(now+version*holdMs-i*1000),related:[],score:100-i,
    ranking:{home:i<10,language:'en',version:3},...(i>1&&i<12?{englishRank:i-1}:{}),
    review:{sourceStatus:'matched',safety:'passed'},imageCredit:'BBC News',imageSourceURL:url,
    imageURL:'https://ichef.bbci.co.uk/news/edition'+version+'img'+i+'.jpg'}
})
const photoEnv=(at,prev)=>{
  const batch=photoBatch(prev,at)
  const original=batch.attach
  batch.attach=(rows,env,_,__,extra)=>original(rows,env,async(_,row)=>({jpeg:Buffer.from(row.url)}),
    async()=>new Response('',{status:403}),extra)
  return batch
}
const view=(items,at=now)=>({stories:items,top:items.filter(s=>s.ranking.home),editionStatus:{homeSince:stamp(at),homeRefreshAfter:stamp(at+holdMs)}})
const prepare=(stories,photos,candidates=[],previous,at=now)=>prepareHome({stories,candidates,photos,previous,now:at})

test('same-event attribution survives publication, community import, saved stories and restart, without a second copy',async t=>{
  const batch=photoEnv(now)
  const rows=stories(), target=rows[0]
  target.title='SpaceX aims to cap Starship flight with unprecedented rocket recovery'
  target.imageRestricted=true
  const url='https://www.straitstimes.com/world/rocket-flight'
  const other={...target,id:articleID(url),source:'The Straits Times',url,imageSourceURL:url,imageCredit:'The Straits Times · Staff',
    imageURL:'https://cassette.sphdigital.com.sg/image/straitstimes/'+'f'.repeat(64),
    imageRestricted:false,date:now-600000,publishedAt:stamp(now-600000),ranking:{home:false}}
  const {items}=await prepare(rows,batch,[other])
  const edition=view(items)
  const first=items[0]
  assert.equal(first.url,target.url)
  assert.equal(first.imageSourceURL,url)
  assert.equal(first.imagePublisher,other.source)
  assert.equal(first.imageCredit,other.imageCredit)
  assert.equal(first.imageURL,'/media/safe-'+createHash('sha256').update(url).digest('hex'))
  assert.ok(attributedCover(first)&&batch.approved(first))
  assert.ok(completeFront(snapshot(edition).rows))
  const page=JSON.parse(buildChannels(edition).channels.global.payload)
  assert.ok(attributedCover(page[0]))
  assert.ok(completeFront(snapshot(view(uniqueCovers(structuredClone(items)))).rows))
  const store=new Store(':memory:')
  t.after(()=>store.close())
  store.importNews(items,stamp(now),{lastSuccessAt:stamp(now),...edition.editionStatus},[])
  const reader=store.identify('Bearer '+store.session().token)
  store.recentReaders=()=>assert.fail('reader activity must not shuffle the held edition')
  for(const row of [store.feed(reader).top[0],store.story(reader,first.id),store.savedStories(reader,[first.id]).get(first.id)]) {
    assert.equal(row.imagePublisher,other.source)
    assert.ok(attributedCover(row))
  }
  const hold=await prepare(stories(),photoEnv(now+1000,batch.state),[other],snapshot(edition),now+1000)
  assert.equal(hold.since,stamp(now))
  assert.equal(hold.items[0].imageSourceURL,url)
  for(const patch of [{imagePublisher:'Wrong outlet'},{imagePublisher:null},{related:[]},{related:[{...first.related[0],original:true}]},
    {imageSourceURL:other.url+'?other'},{imageURL:'https://assets.invalid/test.jpg'}]) {
    assert.ok(!attributedCover({...first,...patch}))
    assert.ok(!uniqueCovers([{...first,...patch}])[0].imageURL)
  }
})

test('two-hour hold is measured from actual publication and survives different feeds and empty local storage',async()=>{
  const batch=photoEnv(now)
  const {items}=await prepare(stories(),batch)
  const prior=view(items)
  const held=snapshot(prior)
  assert.ok(completeFront(held.rows))
  const before=buildChannels(prior).versions
  for(const elapsed of [1,600000,holdMs-1,holdMs,holdMs+150000]){
    const next=photoEnv(now+elapsed,structuredClone(batch.state))
    const fresh=stories(1).reverse()
    const data=await prepare(fresh,next,[],JSON.parse(JSON.stringify(held)),now+elapsed)
    const after=buildChannels(view(data.items)).versions
    assert.ok(completeFront(snapshot(view(data.items)).rows))
    assert.ok(data.items.some(row=>row.url===fresh[0].url))
    if(elapsed<holdMs) {
      assert.equal(data.since,stamp(now))
      assert.equal(after.global,before.global)
      assert.equal(after.english,before.english)
    } else {
      assert.equal(data.since,undefined)
      assert.notEqual(after.global,before.global)
      assert.notEqual(after.english,before.english)
    }
  }
})

test('no related image or forbidden photo uses the next illustrated report, keeps original in topics',async()=>{
  const rows=stories(), missing=rows[0]
  missing.imageRestricted=true
  const {items}=await prepare(rows,photoEnv(now),[{...missing,date:now}])
  const entry=items.find(s=>s.id===missing.id)
  assert.ok(entry && !entry.imageURL && !entry.ranking.home)
  const held=snapshot(view(items)).rows
  assert.ok(completeFront(held))
  assert.equal(held[0].id,rows[1].id)
  assert.equal(new Set(held.map(s=>s.imageURL)).size,held.length)
})

test('explicit image withdrawal overrides the hold and a failed rotation can keep the prior safe edition',async()=>{
  const batch=photoEnv(now)
  const {items}=await prepare(stories(),batch)
  const previous=snapshot(view(items))
  const current={...stories()[0],date:now,imageRestricted:true}
  const changed=await prepare(stories(),photoEnv(now+1,batch.state),[current],previous,now+1)
  assert.ok(!changed.items.find(s=>s.id===current.id).imageURL)
  const late=await prepare(stories(1).map(s=>({...s,imageRestricted:true})),photoEnv(now+holdMs,batch.state),[],previous,now+holdMs)
  assert.equal(late.since,previous.since)
  assert.deepEqual(late.items.slice(0,previous.rows.length),previous.rows)
  await assert.rejects(prepare(stories().map(s=>({...s,imageRestricted:true})),photoEnv(now)),/No complete/)
})

test('two illustrated leaders matched to the same event occupy one place on each new board',async()=>{
  const rows=stories()
  const {items}=await prepare(rows,photoEnv(now))
  const link='https://www.straitstimes.com/world/article'
  const same=[rows[2].id,rows[3].id]
  const leads=picturedLeads(items,now,new Map(same.map(id=>[id,[link]])))
  assert.ok(completeFront(leads))
  for(const list of [leads.filter(s=>s.ranking.home),leads.filter(s=>s.englishRank)]) {
    assert.equal(list.filter(row=>same.includes(row.id)).length,1)
  }
})

test('a crop found on a cached board is repaired in place, retaining the other nine for both languages',async()=>{
  const batch=photoEnv(now)
  const {items}=await prepare(stories(),batch)
  const previous=snapshot(view(items))
  const original=previous.rows[2],copy=previous.rows[4]
  // Independently resampled 8x8 lightness grids of one scene. One card has
  // lost most of a row at the top and gained a broadcaster mark at bottom left.
  const originalGrid=Buffer.from(Array.from({length:64},(_,i)=>40+((23*i)%164)).concat([112,108,111]))
  const shifted=Buffer.from(originalGrid)
  for(let i=0;i<56;i++)shifted[i]=Math.round((originalGrid[i]+3*originalGrid[i+8])/4)
  shifted[49]+=25
  const state=structuredClone(batch.state)
  for(const record of Object.values(state.entries)){
    if(record.story===original.id)record.grid=originalGrid.toString('base64')
    if(record.story===copy.id)record.grid=shifted.toString('base64')
  }
  const next=photoEnv(now+1,state)
  assert.deepEqual([...next.conflicts(previous.rows)],[copy.id])
  const repaired=await prepare(stories(),next,[],previous,now+1)
  const rows=snapshot(view(repaired.items)).rows
  assert.ok(completeFront(rows))
  assert.equal(next.conflicts(rows).size,0)
  for(const [i,row] of rows.entries()) {
    assert.equal(row.englishRank,previous.rows[i].englishRank)
    if(i===4)assert.notEqual(row.id,copy.id)
    else assert.deepEqual(row,previous.rows[i])
  }
})

test('rotation fills gaps from individually rechecked previous reports without retaining unreadable rows',async()=>{
  const batch=photoEnv(now)
  const {items}=await prepare(stories(),batch)
  const previous=snapshot(view(items))
  const newer=stories(1).slice(0,5)
  const denied=new Set(previous.rows.slice(0,3).map(s=>s.id))
  const reading={ready:row=>!denied.has(row.id)}
  const at=now+holdMs+50
  const revoked={...previous.rows[3],date:now,imageRestricted:true}
  const result=await prepareHome({stories:newer,candidates:[revoked],photos:photoEnv(at,batch.state),previous,now:at,reading})
  const rows=snapshot(view(result.items,at)).rows
  assert.ok(completeFront(rows))
  assert.equal(result.since,undefined)
  assert.ok(rows.every(r=>reading.ready(r)&&r.id!==revoked.id))
  assert.equal(rows.filter(row=>newer.some(r=>r.id===row.id)).length,5)
})

test('a readable hot story gets a cover lookup before rotation without changing the held ten or raising the budget',async()=>{
  const batch=photoEnv(now)
  const {items}=await prepare(stories(),batch)
  const previous=snapshot(view(items))
  const at=now+holdMs-60000, next=photoEnv(at,batch.state)
  const rows=stories(1).map(row=>({...row,publishedAt:stamp(at-120000)}))
  const hot=rows.at(-1), restricted=rows.at(-2)
  for(const r of [hot,restricted]){
    delete r.imageURL
    Object.assign(r.ranking,{searchMarkets:2,trendBoost:18})
  }
  restricted.imageRestricted=true
  const attach=next.attach
  let prefetched
  next.attach=(...args)=>{prefetched=args[4];return attach(...args)}
  const out=await prepareHome({stories:rows,candidates:[],photos:next,previous,now:at,reading:{ready:()=>true}})
  assert.equal(prefetched.size,3)
  assert.ok(prefetched.has(hot.id))
  assert.ok(!prefetched.has(restricted.id))
  assert.equal(out.since,previous.since)
  assert.deepEqual(out.items.filter(r=>r.ranking.home).map(r=>r.id),previous.rows.filter(r=>r.ranking.home).map(r=>r.id))
})

test('a revoked cover changes one slot even when a newer replacement arrives mid-hold',async()=>{
  const batch=photoEnv(now)
  const {items}=await prepare(stories(),batch)
  const previous=snapshot(view(items))
  const at=now+holdMs/2
  const current={...stories()[0],date:now,imageRestricted:true}
  const next=()=>stories(1).map(row=>({...row,publishedAt:stamp(at-5000)}))
  const images=photoEnv(at,batch.state)
  const changed=await prepare(next(),images,[current],previous,at)
  const revised=snapshot(view(changed.items,Date.parse(changed.since)))
  assert.equal(changed.since,previous.since)
  assert.notEqual(revised.rows[0].id,previous.rows[0].id)
  assert.deepEqual(revised.rows.slice(1),previous.rows.slice(1))
  const stable=await prepare(next(),photoEnv(at+120000,images.state),[],revised,at+120000)
  assert.equal(stable.since,previous.since)
  assert.deepEqual(stable.items.slice(0,revised.rows.length),revised.rows)
})
