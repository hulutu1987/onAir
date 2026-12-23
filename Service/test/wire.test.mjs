import './fixtures/publisher-runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {articleID} from '../feeds/parse.mjs'
import {publicWire,screenWire,validWire,inWindow} from '../feeds/wire.mjs'

const now=Date.now()
const ago=ms=>new Date(now-ms).toISOString()
function item(number,overrides={}) {
  const url=overrides.url??'https://www.bbc.co.uk/news/articles/'+number
  return {url,id:articleID(url),source:'BBC News',language:'en',publishedAt:ago(number*60_000),
    region:'全球',topic:'科技',title:'New museum opens in region '+number,
    summary:'The local community welcomes the opening of a new museum for visitors.',
    ...overrides}
}
const result=async (items,prior=[])=>publicWire(await screenWire(items,prior,now),now)

test('wire is strictly rolling for 24 hours with no future or invalid dates',()=>{
  assert.ok(inWindow(ago(0),now))
  assert.ok(inWindow(ago(86_399_999),now))
  for(const date of [ago(86_400_000),ago(-1),'bad date','2026-02-30T12:00:00Z']) assert.equal(inWindow(date,now),false)
})

test('only screened English text from publisher articles is eligible',async()=>{
  const items=[item(2,{imageURL:'private',vote:'private',comments:['private'],contact:'private',body:'private'}),
    item(1),item(3,{title:'New museum opens in region 2!'}),item(4,{language:'pt'}),
    item(5,{title:'News 中国'}),item(6,{kind:'original'}),item(7,{forwardedBy:{}}),
    item(8,{author:{}}),item(9,{linkShared:true}),item(10,{source:'Unknown'}),
    item(11,{url:'https://bbc.co.uk.invalid.example/story'}),item(12,{url:'https://www.bbc.co.uk/video/12'}),
    item(13,{title:'Listen: a report'}),item(14,{summary:'private porn video'}),
    item(15,{submittedBy:{}}),item(16,{url:'http://www.bbc.co.uk/news/articles/16'}),item(1440),item(-5)]
  assert.equal(publicWire(items,now).length,0)
  const wire=await result(items)
  assert.deepEqual(wire.map(x=>x.id),[item(1).id,item(2).id])
  assert.doesNotMatch(JSON.stringify(wire),/private|image|vote|review|comments|body/)
  assert.ok(validWire(wire,now))
  assert.ok(!validWire(wire.toReversed(),now))
  assert.ok(!validWire([wire[0],wire[0]],now))
  assert.ok(!validWire([{...wire[0],imageURL:'private'}],now))
})

test('archive survives feed rotation, edits retain their time and unsafe edits evict older wording',async()=>{
  const prior=await result([item(21),item(93),item(7),item(20)])
  const rows=await result([item(21,{publishedAt:ago(5),title:'Museum opens new exhibition'}),
    item(7,{title:'private porn video'}),item(15)],prior)
  assert.deepEqual(rows.map(x=>x.id),[15,20,21,93].map(x=>item(x).id))
  assert.equal(rows[2].title,'Museum opens new exhibition')
  assert.equal(rows[2].publishedAt,item(21).publishedAt)
  assert.deepEqual(await result([],prior.map(x=>({...x,publishedAt:ago(86_400_000)}))),[])
})

test('paired feed keeps non-ranked bulletins, hides reported items per reader and ages out old rows',async t=>{
  const {Store}=await import('../store.mjs')
  const {makeServer}=await import('../server.mjs')
  const {once}=await import('node:events')
  const db=new Store(':memory:')
  const server=makeServer(db)
  t.after(()=>{server.close();db.close()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const media=Array.from({length:12},(_,i)=>({...item(i+1),score:12-i,review:{safety:'passed'}}))
  const wire=await result([item(1),item(2),item(88)])
  db.importNews(media,ago(0),{lastSuccessAt:ago(0),wireCount:4},[...wire,item(1441)])
  const {token}=db.session()
  const reader=db.identify('Bearer '+token)
  const read=async key=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/feed',{headers:{authorization:'Bearer '+key}})
    assert.equal(response.status,200)
    return response.json()
  }
  assert.deepEqual((await read(token)).wire,wire)
  db.report(reader,item(1).id,'Please check this story')
  const page=await read(token)
  assert.deepEqual(page.wire,wire.slice(1))
  assert.equal(page.editionStatus.wireCount,2)
  assert.equal(page.top.length,10)
  assert.ok(page.stories.every(x=>!('yes' in x || 'no' in x || 'oversight' in x || 'vote' in x)))
  assert.deepEqual((await read(db.session().token)).wire,wire)
  assert.throws(()=>db.importNews([...media,media[0]],ago(0),{},[]))
  assert.equal(db.wire.length,4)
})
