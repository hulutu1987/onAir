import {databaseURL,projectID} from '../firebase-target.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {gunzipSync} from 'node:zlib'
import {run} from '../edge/publisher.mjs'
import {database} from '../edge/database.mjs'
import {articleID} from '../feeds/parse.mjs'

const stamp=age=>new Date(Date.now()-age*1000).toISOString()
function feed(age=1) {
  const updatedAt=stamp(age)
  const stories=Array.from({length:40},(_,i)=>{
    const url='https://www.bbc.co.uk/news/articles/'+i
    return {id:articleID(url),source:'BBC News',url,topic:'国际',region:'全球',
      title:'New museum reopens '+i,summary:'A report on events at the new museum.',publishedAt:updatedAt,
      review:{safety:'passed',sourceStatus:'matched'},ranking:{home:i<10},englishRank:i<10?i+1:undefined}
  })
  const {id,source,url,topic,region,title,summary,publishedAt}=stories[0]
  return {updatedAt,stories,top:stories.slice(0,10),wire:[{id,source,url,topic,region,title,summary,publishedAt}],
    editionStatus:{sourceCount:8,feedCount:10,coverCount:0,wireCount:1}}
}

function fixture(mode='active') {
  const items={'edge/mode':mode}, reads=[], patches=[], put=[]
  const cache=new Map()
  let tag=0, runs=0
  const db={
    async get(path){reads.push(path);return items[path]??null},
    async put(path,data){put.push(path);items[path]=data},
    async readTag(path){return {etag:String(tag),value:items[path]??null}},
    async cas(path,etag,value){
      if(String(tag)!==etag) return false
      tag++
      items[path]=value
      return true
    },
    async patch(patch) {
      patches.push(patch)
      Object.assign(items,patch)
      items['edition/updatedAt']=patch.edition.updatedAt
    }
  }
  const args={env:{},role:'primary',trigger:'cron',db,
    storage:{get:key=>cache.get(key),put:(key,data)=>cache.set(key,data)},
    async collector(){runs++;return feed()}}
  const publish=(overrides={})=>run({...args,...overrides})
  const seed=age=>{
    const data=feed(age)
    items.edition={updatedAt:data.updatedAt,payload:JSON.stringify(data)}
    items['edition/updatedAt']=data.updatedAt
    return data
  }
  return {items,reads,patches,put,cache,db,publish,seed,runs:()=>runs}
}

test('off, missing and unknown modes stay idle; probes run both collectors but only write private summaries',async()=>{
  const f=fixture()
  for(const mode of [null,'off','other']) {
    f.items['edge/mode']=mode
    await f.publish()
  }
  assert.equal(f.runs(),0)
  assert.equal(f.put.length,0)
  f.items['edge/mode']='probe'
  for(const role of ['primary','standby']) {
    const result=await f.publish({role})
    assert.equal(result.status,'probed')
    assert.equal(result.wire,1)
    assert.equal(result.stories,40)
  }
  assert.deepEqual(f.put,['edge/primary','edge/standby'])
  assert.equal(f.patches.length,0)
  assert.equal(f.items['edge/lease'],undefined)
})

test('manual handoff allows one immediate edition only from the designated role',async()=>{
  const f=fixture('standby')
  f.seed(12)
  assert.equal((await f.publish()).status,'waiting')
  const role='standby'
  assert.equal((await f.publish({role,collector:async()=>feed(6)})).status,'published')
  assert.equal((await f.publish({role,trigger:'alarm'})).status,'fresh')
  f.items['edge/mode']='primary'
  assert.equal((await f.publish({role})).status,'waiting')
  assert.equal((await f.publish()).status,'published')
  assert.equal((await f.publish()).status,'fresh')
  assert.equal(f.patches.length,2)
  assert.equal(f.items['edge/last'].role,'primary')
  assert.equal(f.items['edge/lease'],null)
})

test('normal schedules enforce 85s freshness, 145s takeover and subsequent standby continuity',async()=>{
  const f=fixture(), role='standby'
  f.seed(84)
  assert.equal((await f.publish()).status,'fresh')
  f.seed(85)
  assert.equal((await f.publish()).status,'published')
  f.seed(144)
  assert.equal((await f.publish({role})).status,'waiting')
  f.seed(145)
  assert.equal((await f.publish({role,collector:async()=>feed(110)})).status,'published')
  assert.equal((await f.publish({role})).status,'published')
  assert.equal((await f.publish()).status,'fresh')
  assert.equal(f.patches.length,3)
})

test('concurrent schedulers contend through one conditional lease; stale owners cannot publish',async()=>{
  const f=fixture()
  const reports=await Promise.all([f.publish(),f.publish({role:'standby'})])
  assert.deepEqual(reports.map(x=>x.status).sort(),['busy','published'])
  assert.equal(f.runs(),1)
  assert.equal(f.patches.length,1)
  for(const conflict of ['version','mode','owner']) {
    const g=fixture()
    const result=await g.publish({collector:async()=>{
      if(conflict==='version') g.seed(10)
      if(conflict==='mode') g.items['edge/mode']='off'
      if(conflict==='owner') await g.db.cas('edge/lease','1',{owner:'second',until:Date.now()+90000})
      return feed()
    }})
    assert.equal(result.status,'changed')
    assert.equal(g.patches.length,0)
    if(conflict==='owner') assert.equal(g.items['edge/lease'].owner,'second')
  }
})

test('history migrates from an existing edition, then resumes via versioned private state and local cache',async()=>{
  const f=fixture('primary')
  const old=f.seed(900)
  const extra=articleID('https://www.bbc.co.uk/news/another')
  let initial
  const first=await f.publish({collector:async({seen,previousWire,photos})=>{
    assert.deepEqual(photos.state.entries,{})
    assert.equal(seen.size,40)
    assert.deepEqual(previousWire,old.wire)
    seen.set(extra,stamp(7200))
    seen.set(articleID('stale'),stamp(8*86400))
    seen.set(articleID('future'),stamp(-600))
    seen.set('bogus',stamp(100))
    initial=feed(300)
    return initial
  }})
  assert.equal(first.changedChannels,18)
  assert.equal(f.reads.filter(x=>x==='edition').length,1)
  const state=f.items['edge/state']
  assert.equal(state.version,initial.updatedAt)
  const decoded=JSON.parse(gunzipSync(Buffer.from(state.packed,'base64')))
  assert.equal(Object.keys(decoded.seen).length,41)
  assert.deepEqual(decoded.wire,initial.wire)
  assert.equal(Object.keys(decoded.channelVersions).length,18)
  for(const patch of f.patches) assert.ok(Object.keys(patch).every(p=>!p.startsWith('photos/')))
  f.items['edge/mode']='active'
  f.reads.length=0
  const collector=async({seen,previousWire})=>{
    assert.ok(seen.has(extra))
    assert.deepEqual(previousWire,initial.wire)
    return {...initial,updatedAt:stamp(220)}
  }
  assert.equal((await f.publish({collector})).changedChannels,0)
  assert.ok(!f.reads.includes('edge/state') && !f.reads.includes('edition'))
  f.cache.set('editionState',state)
  f.items['edge/mode']='standby'
  const next=await f.publish({role:'standby',collector:async data=>({...await collector(data),updatedAt:stamp(10)})})
  assert.equal(next.changedChannels,0)
  assert.ok(f.reads.includes('edge/state') && !f.reads.includes('edition'))
  assert.deepEqual(Object.keys(f.patches[2]).sort(),['edge/last','edge/state','edition'])
})

test('invalid wire, incomplete edition, collector failure and expired lease retain last good edition without leaking errors',async()=>{
  for(const failure of ['wire','minimum','collect','timeout']) {
    const f=fixture()
    const old=f.seed(500)
    const collector=async()=>{
      const data=feed()
      if(failure==='collect') throw Error('sensitive detail')
      if(failure==='wire') data.wire[0].private='sensitive detail'
      if(failure==='minimum') data.editionStatus.feedCount=2
      if(failure==='timeout') f.items['edge/lease'].until=Date.now()+5000
      return data
    }
    await assert.rejects(f.publish({collector}),/^Error: Edge publisher failed at (validation|collect|recheck)$/)
    assert.equal(f.items['edge/primary'].status,'failed')
    assert.doesNotMatch(JSON.stringify(f.items['edge/primary']),/sensitive detail/)
    assert.equal(f.items['edition/updatedAt'],old.updatedAt)
    assert.equal(f.patches.length,0)
  }
})

test('ambiguous publication keeps lease until timeout, then allows a different node to take over',async()=>{
  const f=fixture()
  const patch=f.db.patch
  f.db.patch=async()=>{throw Error('network timeout')}
  await assert.rejects(f.publish(),/failed at publish/)
  assert.equal((await f.publish({role:'standby'})).status,'busy')
  f.db.patch=patch
  f.items['edge/lease'].until=Date.now()-1
  assert.equal((await f.publish({role:'standby'})).status,'published')
})

test('publisher and Firebase adapter agree on private paths, silent writes and conditional release',async t=>{
  const endpoint=databaseURL+'/v1/'+'a'.repeat(48)
  const env={NEWSMAN_ENDPOINT:endpoint,PUBLISHER:JSON.stringify({project_id:projectID})}
  const db=database(env,async()=> 'fake')
  const f=fixture()
  const calls=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.ok(url.startsWith(endpoint))
    const path=url.slice(endpoint.length).replace(/^\//,'').split('.json')[0]
    calls.push([init.method,path])
    if(init.method==='GET') {
      if(init.headers['X-Firebase-ETag']) {
        const {etag,value}=await f.db.readTag(path)
        return Response.json(value,{headers:{etag}})
      }
      return Response.json(await f.db.get(path))
    }
    assert.equal(url.endsWith('?print=silent'),path!=='edge/lease')
    const body=JSON.parse(init.body)
    if(init.method==='PATCH') await f.db.patch(body)
    else if(path==='edge/lease') assert.ok(await f.db.cas(path,init.headers['if-match'],body))
    else await f.db.put(path,body)
    return path==='edge/lease'?Response.json(body):new Response(null,{status:204})
  })
  const result=await f.publish({db})
  assert.equal(result.status,'published')
  assert.equal(f.items['edge/lease'],null)
  assert.deepEqual(calls.filter(([method])=>method==='PATCH'),[['PATCH','']])
})

test('standby restores a frozen front page and updates the wire without revising either home channel', async()=>{
  const f=fixture()
  const first=feed(350)
  const since=stamp(6900)
  first.editionStatus.homeSince=since
  first.editionStatus.homeRefreshAfter=new Date(Date.parse(since)+7200000).toISOString()
  const firstRows=first.top
  for(const [i,row] of firstRows.entries()){
    row.publishedAt=stamp(7600)
    row.imageURL='/media/safe-'+String(i).padStart(64,'0')
    row.imageSourceURL=row.url
    row.imageCredit=row.source
  }
  const a=await f.publish({collector:async()=>first})
  assert.equal(a.status,'published')
  f.cache.clear()
  const next=feed()
  const b=await f.publish({role:'standby',collector:async({previousHome})=>{
    assert.deepEqual(previousHome,{since,rows:firstRows})
    return {...next,top:previousHome.rows,stories:[...previousHome.rows,...next.stories.slice(10)],editionStatus:first.editionStatus}
  }})
  assert.equal(b.status,'published')
  assert.equal(b.role,'standby')
  const patch=f.patches.at(-1)
  assert.ok(!patch['channels/global'] && !patch['channels/english'])
  assert.equal(JSON.parse(patch.edition.payload).wire[0].publishedAt,next.wire[0].publishedAt)
})
