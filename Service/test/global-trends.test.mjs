import test from 'node:test'
import assert from 'node:assert/strict'
import {analyze} from '../trends/engine.mjs'
import {rankNews,rankScreened,picturedLeads} from '../feeds/rank.mjs'
import {publicNews} from '../community/release.mjs'

const now=Date.parse('2026-12-26T10:00:00Z')
const minute=60_000
function item(i,title,age=4,region='欧洲') {
  const date=now-age*minute
  const url='https://example.org/news/'+i
  return {id:'feed-'+i.toString(16).padStart(24,'0'),title,url,source:'Desk '+i,topic:'国际',
    date,region,publishedAt:new Date(date).toISOString(),summary:title,language:'en',
    review:{safety:'passed',sourceStatus:'matched'},imageCredit:'Desk '+i,imageURL:url+'.jpg',imageSourceURL:url}
}
function board(geo,region,label,strength=.85,age=0,provider='Google Trends') {
  return {geo,region,provider,at:now-age*minute,rows:[{label,strength,related:[]}]}
}
const event=item(1,'Lisbon ferry terminal reopens following severe flooding')
const second=item(2,'Lisbon ferry terminal reopens as rescue crews depart')
const US=board('US','北美洲','severe flooding')
const CA=board('CA','北美洲','rescue crews')
const AU=board('AU','大洋洲','rescue crews')
const score=(rows,boards={})=>analyze(rows,boards,{},now).rankings[0].boost

test('combine different search queries and platform confirmations across the same event',()=>{
  const rows=[event,second]
  const single=score(rows,{US})
  const nearby=score(rows,{US,CA})
  const global=analyze(rows,{US,AU},{},now)
  assert.equal(global.summary.events,1)
  assert.equal(global.summary.multiMarketEvents,1)
  assert.equal(global.summary.crossRegionEvents,1)
  assert.equal(analyze(rows,{US,CA},{},now).summary.crossRegionEvents,0)
  assert.ok(nearby>single)
  for(const row of global.rankings){
    assert.equal(row.searchMarkets,2)
    assert.ok(row.boost>nearby&&row.boost<=45)
  }
  const a=board(undefined,undefined,event.title,.7,0,'Mastodon')
  const b=board(undefined,undefined,second.title,.7,0,'Bluesky')
  const networks=analyze(rows,{a,b},{},now)
  assert.ok(networks.rankings.every(x=>x.searchMarkets===0&&x.trendPlatforms===2))
  assert.equal(networks.summary.crossRegionEvents,0)
  assert.ok(score(rows,{a,b})>score(rows,{a}))
})

test('reposts, adjacent queries, generic headlines, expired boards and nearly empty markets do not manufacture reach',()=>{
  const rows=[event,second]
  const stale={...AU,at:now-30*minute}
  const copy={...item(3,event.title),platform:'Bluesky'}
  const sameGeo={...US,rows:[...US.rows,...CA.rows]}
  assert.equal(score([...rows,copy],{US,sameGeo,stale}),score(rows,{US}))
  assert.equal(score([event,{...second,source:event.source}]),score([event]))
  assert.equal(score([event],{US}),score([event],{US,other:{...US,geo:'FR',region:'欧洲',rows:[{label:'severe flooding',strength:0,related:[]}]}}))
  assert.ok(score(rows,{US,AU})>score(rows,{US,AU:{...AU,at:now-25*minute}}))
  assert.equal(analyze(rows,{single:board('US','北美洲','flooding')},{},now).summary.searchHits,0)
  assert.ok(score([event,second])>score([event,{...second,date:now-58*minute}]))
})

const titles=['Museum adds paintings','Lunar mission launches','Farmers protest tariffs','Airline cancels flights',
  'Court hears appeal','Miners reach agreement','Railway workers strike','Researchers map coral reefs',
  'Earthquake damages roads','New park opens','Copper production drops','Central bank raises rates']
const front=rows=>rows.filter(s=>s.ranking.home)
const english=rows=>rows.filter(s=>s.englishRank).toSorted((a,b)=>a.englishRank-b.englishRank)
const signals=(rows,boost=30)=>new Map(rows.map(x=>[x.id,{trendBoost:boost,searchMarkets:3,trendPlatforms:1}]))
test('both editions prefer comparable regional alternatives without mandatory slots or relaxing safety',()=>{
  const local=titles.slice(0,10).map((title,i)=>item(i,title))
  const rising=item(10,titles[10],14,'非洲')
  const old=item(11,titles[11],150,'亚洲')
  const rows=[...local,rising,old]
  const ranked=rankScreened(rankNews(rows,now,160,signals([old])),now)
  const pictured=picturedLeads(ranked,now)
  for(const edition of [ranked,pictured])for(const list of [front(edition),english(edition)]) {
    assert.equal(list.length,10)
    assert.ok(list.some(r=>r.id===rising.id))
    assert.ok(!list.some(r=>r.id===old.id))
  }
  const demand=rankNews(rows,now,160,signals(local))
  assert.ok(front(demand).every(s=>s.region==='欧洲'))
  const corrected=ranked.map(s=>s.id===rising.id?{...s,correction:{verdict:'no'}}:s)
  assert.ok(!front(rankScreened(corrected,now)).some(s=>s.id===rising.id))
})

test('a truce covered in two languages takes one slot while a different development stays eligible',()=>{
  const local=item(20,'Russia targets Kyiv after holiday truce ends')
  const other={...item(21,'基辅停火结束后遇袭，多地拉响警报'),language:'zh'}
  const extra=item(22,'Kyiv opens new railway line')
  const rows=[local,other,extra,...titles.map((title,i)=>item(i,title,15))]
  const ranked=rankNews(rows,now,160,new Map())
  for(const list of [front(ranked),english(ranked)]) {
    assert.equal(list.filter(x=>[local.id,other.id].includes(x.id)).length,1)
    assert.ok(list.some(x=>x.id===extra.id))
  }
})

test('English fallback respects the edition lock and does not repeat a linked report or a corrected item',()=>{
  const stamp=new Date(now-20*minute).toISOString()
  const pool=titles.map((t,i)=>({...item(i,t),ranking:{version:3,language:'en',home:i<10}}))
  pool[1].related=[{url:pool[0].url,title:pool[0].title,source:pool[0].source}]
  pool[2].correction={verdict:'no'}
  pool[11].ranking.trendBoost=22
  pool[11].ranking.searchMarkets=3
  const released=publicNews(pool,stamp,{},now)
  const top=english(released).map(s=>s.id)
  assert.equal(top[0],pool[11].id)
  assert.equal(top.length,10)
  assert.equal(top.filter(id=>[pool[0].id,pool[1].id].includes(id)).length,1)
  assert.ok(!top.includes(pool[2].id))
  const previous={homeSince:stamp,listings:Object.fromEntries(released.map(s=>[s.id,{englishRank:s.englishRank}]))}
  pool[11].ranking.trendBoost=0
  assert.deepEqual(english(publicNews(pool.toReversed(),stamp,previous,now+minute)).map(s=>s.id),top)
  assert.deepEqual(released.map(s=>s.ranking.home),pool.map(s=>s.ranking.home))
  const replacement=item(31,'Coastal communities reopen the new library')
  const other=[...pool.filter(s=>s.id!==top[2]),{...replacement,ranking:{version:3,language:'en'}}]
  const repaired=english(publicNews(other,stamp,previous,now+minute)).map(s=>s.id)
  assert.equal(repaired.length,10)
  assert.notEqual(repaired[2],top[2])
  assert.deepEqual(repaired.filter((_,i)=>i!==2),top.filter((_,i)=>i!==2))
})
