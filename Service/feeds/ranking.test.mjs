import test from 'node:test'
import assert from 'node:assert/strict'
import { rankNews, rankScreened } from './rank.mjs'
import { Store } from '../store.mjs'
import { correctStory } from '../supervisors.mjs'
import { addComment, changeComment } from '../discussion.mjs'

const now=Date.parse('2026-12-21T11:30:00Z')
const iso=m=>new Date(now-m*60000).toISOString()
const make=(i,title,source='Desk '+i,age=i)=>({
  id:'feed-'+i, source, language:'en', title, topic:'国际',region:'全球',scope:'world',position:0,
  publishedAt:iso(age), url:'https://example.org/story/'+i, summary:title, related:[],
  review:{sourceStatus:'matched',status:'uncertain',safety:'passed',reason:'Test'}
})
const base=()=>['Cairo hosts summit','Paris subway reopens','Berlin workers strike','Lisbon wind farm launched',
  'Crossing reopens in Seoul','Flood alert for Hanoi','Athletics meet cancelled','Rocket lands safely',
  'Copper prices fall','Quake felt in Chile','New Lagos airport','Brazil wins election','Nairobi streets reopen',
  'Museum acquires drawing','Concert venue expands','Fuel prices climb'].map((title,i)=>make(i,title))
function english(items) { return items.filter(x=>x.englishRank).sort((a,b)=>a.englishRank-b.englishRank) }

test('both editions refill after safety review, cap publisher families and exclude corrections',()=>{
  const data=base().map((x,i)=>i<5?{...x,source:i%2?'BBC Sport':'BBC News'}:x)
  const ranked=rankNews(data,now)
  ranked[0].review.safety='blocked'
  ranked[1].oversight={correction:{verdict:'no'}}
  ranked[2].correction={verdict:'no'}
  const next=rankScreened(ranked,now)
  for(const list of [next.filter(x=>x.ranking.home),english(next)]) {
    assert.equal(list.length,10)
    assert.ok(list.filter(x=>x.source.startsWith('BBC')).length<=2)
    assert.ok(list.every((x,i)=>![ranked[0].id,ranked[1].id,ranked[2].id].includes(x.id) && (!i||x.publishedAt<=list[i-1].publishedAt)))
  }
  assert.equal(next.some(x=>x.review.safety!=='passed'),false)
})
test('language and network copies cannot crowd out a second event in the same country',()=>{
  const a=make(21,'Investigators examine factory explosion in Serbia','A',1)
  const b={...make(22,'塞尔维亚工厂爆炸后紧急疏散','B',2),language:'zh'}
  const c={...make(23,'Serbian parliament holds election','C',1),platform:'Bluesky'}
  const d={...make(24,a.title,'A',2),platform:'X'}
  const full=rankNews([a,b,c,d,...base()],now)
  const top=full.slice(0,10)
  assert.equal(top.filter(x=>[a.id,b.id,d.id].includes(x.id)).length,1)
  assert.ok(top.some(x=>x.id===c.id))
  assert.ok(full.some(x=>x.id===d.id))
  assert.equal(full.find(x=>x.id===a.id).ranking.recentSources,1)
})
test('industry and country names alone do not merge separate developments',()=>{
  const items=[make(1,'China threatens measures against US laws to restrict AI chip exports'),
    make(2,'Chinese AI developers tailor models to domestic chips as US curbs tighten')]
  assert.equal(rankNews(items,now).length,2)
})
test('network velocity is relative to the same publisher, decays and never refreshes old news',()=>{
  const posts=[0,1,2,3].map((i)=>({...make(50+i,['Coral survey','Moon samples','Currency reform','Health bulletin'][i],'Community',i===3?240:4),
    platform:'Bluesky',handle:'@press',socialActions:[0,3,20,5000000][i]}))
  const isolated={...make(60,'Hockey scores','Separate',3),platform:'Bluesky',handle:'@other',socialActions:1e6}
  const ranked=rankNews([...posts,...base(),isolated],now)
  assert.equal(ranked.find(x=>x.id===posts[2].id).ranking.networkMomentum,true)
  assert.equal(ranked.find(x=>x.id===isolated.id).ranking.networkMomentum,false)
  assert.ok(!ranked.slice(0,10).some(x=>x.id===posts[3].id))
})
test('reposts, a corrected story and a hidden entry cannot refill either home list',t=>{
  const db=new Store(':memory:')
  t.after(()=>db.close())
  const items=rankScreened(rankNews(base(),now),now)
  db.importNews(items,new Date(now).toISOString())
  const reader=db.identify('Bearer '+db.session().token)
  db.report(reader,items[0].id,'Duplicate')
  correctStory(db.db,items[1].id,'no','https://example.org/correction','The publisher withdrew its report.')
  const feed=db.feed(reader)
  for(const list of [feed.top,english(feed.stories)]) {
    assert.equal(list.length,10)
    assert.ok(!list.some(x=>[items[0].id,items[1].id].includes(x.id)))
  }
})
test('archived negative ratings neither downrank media nor reduce its momentum',()=>{
  const ranked=rankNews(base(),now)
  const compare=rows=>rankScreened(rows,now).map(({id,score,englishRank,ranking})=>({id,score,englishRank,ranking}))
  const expected=compare(ranked)
  ranked[0].oversight={yes:0,no:8}
  assert.deepEqual(compare(ranked),expected)
})
test('reader signal needs three verified commenters, unaffected by past media votes or repeated comments',async t=>{
  const store=new Store(':memory:')
  t.after(()=>store.close())
  store.importNews(rankScreened(rankNews(base(),now),now),new Date(now).toISOString())
  const readers=Array.from({length:4},(_,i)=>{
    const id=store.identify('Bearer '+store.session().token)
    if (i<3) {
      store.db.prepare("INSERT INTO profiles VALUES (?,?,'pending',?,?,?,?)").run(id,id,'Test',id+'@example.invalid',Buffer.from([1]),iso(0))
      store.review(id,true)
    }
    return id
  })
  const item='feed-6'
  for (const id of readers) {
    assert.throws(()=>store.vote(id,item,'yes'),{status:403})
    store.db.prepare("INSERT INTO votes VALUES (?,?,'yes')").run(item,id)
    store.db.prepare(`INSERT INTO nm_judgments(storyID,userID,firstAt,lastAt,lastVote)
      VALUES (?,?,?,?,'yes')`).run(item,id,Date.now(),Date.now())
  }
  const signal=()=>store.feed(readers[3]).stories.find(x=>x.id===item).ranking.readerInterest
  assert.equal(signal(),false)
  const comment=i=>addComment(store,readers[i],item,{text:'More information?'},async()=>{})
  for(const i of [0,0,1,3]) await comment(i)
  assert.equal(signal(),false)
  store.db.prepare("UPDATE votes SET vote='no' WHERE storyID=? AND userID=?").run(item,readers[1])
  const result=await comment(2)
  assert.equal(signal(),true)
  assert.equal(store.recentReaders([item],Date.now()).get(item),3)
  const third=result.comments.find(c=>c.author.id===readers[2])
  changeComment(store.db,readers[2],item,third.id,'delete')
  assert.equal(signal(),false)
  await comment(2)
  assert.equal(signal(),true)
  assert.equal(store.recentReaders([item],Date.now()+31*60000).size,0)
})

test('two posts with different headlines linking to the same original cannot occupy two top slots',()=>{
  const articleURL='https://apnews.com/article/local-report'
  const post={platform:'Bluesky',articleURL,handle:'@apnews.com'}
  const a={...make(60,'New museum exhibition opens in Rome','AP',1),...post}
  const b={...make(61,'Thousands attend inaugural cultural festival','AP',2),...post}
  const result=rankNews([a,b,...base()],now)
  for(const list of [result.filter(x=>x.ranking.home),english(result)]) {
    assert.equal(list.filter(i=>[a.id,b.id].includes(i.id)).length,1)
    assert.equal(list.length,10)
  }
  for(const row of result.filter(i=>i.platform==='Bluesky')) {
    assert.equal(row.ranking.recentSources,1)
    assert.equal(row.related[0].url,articleURL)
    assert.equal(row.related[0].publishedAt,undefined)
  }
})
