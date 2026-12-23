import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {Accounts} from '../community/accounts.mjs'
import {Library} from '../community/library.mjs'
import {readerFeedResponse,refreshForReader} from '../community/reader-feed.mjs'
import {route} from '../routes.mjs'
import {articleID} from '../feeds/parse.mjs'
import {correctStory} from '../supervisors.mjs'

const now=Date.parse('2026-12-22T14:00:00Z')
const iso=time=>new Date(time).toISOString()

function fixture(t){
  t.mock.timers.enable({apis:['Date'],now})
  const db=new DatabaseSync(':memory:'),store=new Accounts(db),library=new Library(store)
  t.after(()=>db.close())
  const start=()=>{
    const auth='Bearer '+store.session().token
    return {auth,id:store.identify(auth)}
  }
  const a=start(),b=start()
  const media=Array.from({length:12},(_,i)=>{
    const url='https://www.bbc.co.uk/news/articles/article'+i
    return {id:articleID(url),url,title:'Museum opens in town '+i,summary:'New exhibition opens this month.',
      topic:'文化',source:'BBC News',region:'欧洲',score:20-i,publishedAt:iso(now-1000),
      review:{safety:'passed',sourceStatus:'matched'}}
  })
  const wire=[{...media[0],publishedAt:iso(now-86_400_000+2000)},media[1],media[2]]
  const publish=(when,rows=media)=>store.importNews(rows,iso(when),{lastSuccessAt:iso(when)},wire)
  publish(now)
  const get=async(reader=a,tag,intervene)=>{
    const req={method:'GET',headers:{authorization:reader.auth,'if-none-match':tag}}
    const feed=await route(store,req,'/feed')
    intervene?.()
    return readerFeedResponse({store,library},req,reader.id,feed,{'X-Content-Type-Options':'nosniff'})
  }
  return {store,library,get,a,b,media,publish}
}
const validator=res=>res.headers.get('etag')
test('conditional feeds use concrete private validators and authenticate before a bodyless 304',async t=>{
  const {get,a,b,store}=fixture(t)
  const first=await get(),tag=validator(first)
  assert.equal(first.status,200)
  assert.match(tag,/^W\/"feed-[0-9a-f]{64}"$/)
  assert.equal((await first.json()).me.id,a.id)
  for(const match of [tag,tag.slice(2),'"stale", '+tag]){
    const next=await get(a,match)
    assert.equal(next.status,304)
    assert.equal(next.body,null)
    assert.equal(validator(next),tag)
    for(const response of [first,next]){
      assert.equal(response.headers.get('cache-control'),'private, no-store')
      assert.equal(response.headers.get('vary'),'Authorization, X-Newsman-Preview')
      assert.equal(response.headers.get('x-content-type-options'),'nosniff')
    }
  }
  for(const mismatch of [undefined,'*','"stale"',tag+'foo',tag.toUpperCase()]){
    assert.equal((await get(a,mismatch)).status,200)
  }
  const unrelated=await get(b,tag)
  assert.equal(unrelated.status,200)
  assert.notEqual(validator(unrelated),tag)
  assert.equal((await unrelated.json()).me.id,b.id)
  await assert.rejects(get({...a,auth:'invalid'},tag),{status:401})
  await assert.rejects(get(a,tag,()=>store.deleteAccount(a.id)),{status:401})
})

test('library and community revisions, profile changes and time expiry invalidate only matching snapshots',async t=>{
  const {get,store,library,a,b}=fixture(t)
  let previous=validator(await get())
  const unchanged=validator(await get(b))
  library.patch(a.id,{topics:['动漫'],operationID:randomUUID(),deviceID:randomUUID()})
  assert.equal((await get(b,unchanged)).status,304)
  const changed=async()=>{
    const res=await get(a,previous)
    assert.equal(res.status,200)
    assert.notEqual(validator(res),previous)
    previous=validator(res)
    return res.json()
  }
  assert.equal((await changed()).libraryRevision,1)
  store.advance()
  assert.equal((await changed()).revision,1)
  store.profile(a.id,{name:'Example Reader',contact:'reader@example.invalid',jpeg:Buffer.from('photo')})
  assert.equal((await changed()).me.status,'pending')
  t.mock.timers.tick(2000)
  const feed=await changed()
  assert.equal(feed.wire.length,2)
  assert.equal(feed.editionStatus.wireCount,2)
  assert.deepEqual(feed.hiddenMediaIDs,[])
})

test('personal reports, withdrawals, corrections and wire-only exclusions survive a switch to read-only',async t=>{
  const {get,store,media,publish,a,b}=fixture(t)
  const prior=validator(await get())
  const [removed,flagged,wrong,reported]=media.map(s=>s.id)
  store.report(a.id,flagged,'Private explanation')
  store.report(a.id,reported,'Personal reason')
  const report=await get(a,prior)
  assert.equal(report.status,200)
  assert.doesNotMatch(await report.clone().text(),/Private explanation|Personal reason/)
  assert.deepEqual((await report.json()).hiddenMediaIDs,[flagged,reported].sort())
  assert.deepEqual((await (await get(b)).json()).hiddenMediaIDs,[])
  store.remove(removed)
  correctStory(store.db,wrong,'no','https://example.org/notice','Correction')
  const corrected=await get(a,validator(report))
  assert.equal(corrected.status,200)
  const body=await corrected.json()
  assert.deepEqual(body.hiddenMediaIDs,[removed,flagged,wrong,reported].sort())
  assert.deepEqual(body.wire,[])
  assert.deepEqual((await (await get(b)).json()).hiddenMediaIDs,[removed,wrong].sort())
  // Two items are archived, but still present as bulletins in the new edition.
  await assert.rejects(get(a,validator(corrected),()=>publish(now+1,media.slice(2))),{status:503})
  const next=await get(a,validator(corrected))
  assert.equal(next.status,200)
  assert.deepEqual((await next.json()).hiddenMediaIDs,[removed,flagged,wrong,reported].sort())
})

test('live readers do not wait on Firebase and a late check can still publish a revision',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now})
  const work=Promise.withResolvers(),scheduled=[]
  const node={store:{updatedAt:iso(now-1000)},refresh:()=>work.promise,ctx:{waitUntil:job=>scheduled.push(job)}}
  await refreshForReader(node)
  assert.deepEqual(scheduled,[work.promise])
  node.store.updatedAt=iso(now-180000)
  const stale=refreshForReader(node)
  t.mock.timers.tick(250)
  await stale
  assert.equal(scheduled.length,2)
  work.resolve('published')
  assert.equal(await scheduled[0],'published')
  node.nextRead=now+35000
  node.refresh=()=>assert.fail('unexpected refresh')
  await refreshForReader(node)
})

test('uninitialized readers wait for the first verified edition, with an error on origin failure',async()=>{
  const node={store:{},refresh:async()=>{throw new Error('unavailable')}}
  await assert.rejects(refreshForReader(node),/unavailable/)
  node.refresh=async()=>{node.store.updatedAt=iso(now)}
  await refreshForReader(node)
  assert.equal(node.store.updatedAt,iso(now))
})
