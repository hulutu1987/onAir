import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {articleID} from '../feeds/parse.mjs'
import {validPublishedEdition} from '../published.mjs'
import {ReplicaStore,checkedPhoto,hash,inspect,maxAge,regions,usable} from '../global/replicas.mjs'
import {preferred,readKey,regionalResponse,replica,select} from '../global/routing.mjs'
import {distribute} from '../global/transfer.mjs'

// Exercise the actual public entry point and Region.commit validation in Node.
// Only the two Workers runtime base classes need a local substitute.
async function loadWorker(){
  const hooks=registerHooks({resolve(specifier,context,next){
    if(specifier==='cloudflare:workers')return {
      url:'data:text/javascript,export class DurableObject{} export class WorkerEntrypoint{}',
      shortCircuit:true
    }
    return next(specifier,context)
  }})
  try{return await import('../global/worker.mjs')}
  finally{hooks.deregister()}
}
const {Region,default:gateway}=await loadWorker()
const jpeg=readFileSync(new URL('fixtures/safe-image.jpg',import.meta.url))
const photo='safe-'+hash(jpeg)
const stamp=(age=0)=>new Date(Date.now()-age).toISOString()
function envelope(feed){
  const payload=JSON.stringify(feed)
  return {payload,digest:hash(payload),updatedAt:feed.updatedAt}
}
function publication(age=10000,ids=[photo]){
  const updatedAt=stamp(age)
  const stories=Array.from({length:40},(_,i)=>{
    const url='https://www.bbc.co.uk/news/articles/'+i
    const row={id:articleID(url),url,topic:'国际',region:'全球',publishedAt:updatedAt,source:'BBC News',
      title:'Museum reopens in town '+i,summary:'The museum opened its newest exhibition this morning.',
      score:40-i,body:'',related:[],review:{safety:'passed',sourceStatus:'matched'},
      ranking:{version:3,home:i<10},englishRank:i<10?i+1:null}
    if(ids[i])Object.assign(row,{imageURL:'/media/'+ids[i],imageSourceURL:url,imageCredit:'BBC News'})
    return row
  })
  const {id,title,summary,source,url,topic,region,publishedAt}=stories[0]
  const feed={updatedAt,editionOrigin:'live',me:{id:'',status:'guest',points:0},platforms:[],
    editionStatus:{lastSuccessAt:updatedAt,storyCount:stories.length,wireCount:1,coverCount:ids.length},
    stories,top:stories.slice(0,10),wire:[{id,title,summary,source,url,topic,region,publishedAt}]}
  assert.ok(validPublishedEdition(feed))
  return envelope(feed)
}

// Execute the production schema and statements with real SQLite transactions.
// A Durable Object cursor returns ArrayBuffers, including for offset views.
function region(t) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const storage={
    sql:{exec(sql,...args){
      if(/^CREATE TABLE/.test(sql))return db.exec(sql)
      // node:sqlite binds ArrayBuffer views, Workers also accepts raw buffers.
      const params=args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v)
      const rows=db.prepare(sql).all(...params).map(row=>{
        for(const [k,v] of Object.entries(row))if(ArrayBuffer.isView(v))row[k]=v.buffer.slice(v.byteOffset,v.byteOffset+v.byteLength)
        return row
      })
      return {toArray:()=>rows}
    }},
    transactionSync(fn){
      db.exec('BEGIN IMMEDIATE')
      try{const result=fn();db.exec('COMMIT');return result}
      catch(error){db.exec('ROLLBACK');throw error}
    }
  }
  const server=new Region({storage},{})
  return {db,storage,store:server.store,server}
}

test('geography maps to one of the six live replica IDs and keeps its placement hint',()=>{
  const cases=[
    ['OC','AU',null,'oc'],['AS','JP',null,'apac-ne'],['AS','CN',null,'apac-ne'],
    ['AS','IN',null,'apac-se'],['AS','SG',null,'apac-se'],['AS','IL',null,'weur'],
    ['EU','FR',null,'weur'],['AF','ZA',null,'weur'],['SA','BR',null,'enam'],
    ['NA','US','CA','wnam'],['NA','CA','BC','wnam'],['NA','MX',null,'wnam'],
    ['NA','US','NY','enam']
  ]
  assert.equal(preferred(),'enam')
  for(const [continent,country,regionCode,expected] of cases){
    assert.equal(preferred({continent,country,regionCode}),expected)
  }
  const env={REGIONS:{idFromName:id=>id,get:(id,options)=>({id,...options})}}
  for(const name of regions)assert.deepEqual(replica(env,name),{id:'live-v1/'+name,locationHint:name})
  assert.throws(()=>replica(env,'unknown'))
})

test('nearby fresh reads avoid fan-out, failures, a stalled node and late versions try peers',async()=>{
  const now=Date.now()
  const sample=age=>({updatedAt:new Date(now-age).toISOString()})
  const calls=[]
  assert.equal((await select('weur',name=>{calls.push(name);return sample(5000)},now)).node,'weur')
  assert.deepEqual(calls,['weur'])
  for(const name of regions){
    const result=await select(name,candidate=>{
      if(candidate===name)throw Error('Offline')
      return sample(5000)
    },now)
    assert.ok(result&&result.node!==name)
  }
  const slow=await select('weur',name=>name==='weur'?new Promise(()=>{}):sample(name==='enam'?60000:10000),now,10)
  assert.equal(slow.node,'apac-se')
  const late=await select('weur',name=>sample({weur:160000,enam:100000,'apac-se':20000}[name]),now)
  assert.equal(late.node,'apac-se')
  const sole=await select('weur',name=>name==='weur'?sample(250000):null,now)
  assert.equal(sole.node,'weur')
  assert.equal(await select('weur',name=>sample(name==='weur'?-31000:maxAge),now),null)
  assert.equal(await select('enam',()=>null,now),null)
  assert.ok(!usable('invalid',now))
})

test('only screened media, genuine publication digests and approved JPEG IDs may enter the replica',t=>{
  const edition=publication(),{store}=region(t)
  assert.deepEqual(inspect(edition),[photo])
  assert.ok(checkedPhoto(photo,jpeg))
  assert.ok(!checkedPhoto(photo,Buffer.from('not an image')))
  const wrong=Buffer.from('not JPEG')
  assert.ok(!checkedPhoto('safe-'+hash(wrong),wrong))
  assert.throws(()=>store.commit({...edition,digest:'0'.repeat(64)}))
  assert.throws(()=>store.commit(publication(maxAge+1000)))
  assert.throws(()=>store.commit(publication(-60000)))
  assert.throws(()=>store.commit(edition,{[photo]:wrong}))
  for(const corrupt of [
    f=>f.me.id='private',f=>f.me.contact='private',f=>f.library={},f=>f.stories[0].kind='original',
    f=>f.stories[0].imageURL='/media/private-avatar',f=>f.stories[0].review.safety='failed',
    f=>f.stories[0].review.sourceStatus='unknown',f=>f.top[0].imageCredit='',
    f=>f.top[0].author={},f=>f.wire[0].submittedBy={},f=>f.stories[0].linkShared=true,
    f=>f.stories[0].contact='private',f=>f.top[0].pictures=['private'],f=>f.wire[0].comments=[],
    f=>f.stories[0].review.contact='private',f=>f.stories[0].ranking.userID='private',
    f=>f.stories[0].related=[{email:'private'}]
  ]){
    const f=JSON.parse(edition.payload)
    // Apply the mutation to both copies so the independent privacy and
    // safety checks still run after headline consistency validation.
    f.top=f.stories.slice(0,10)
    corrupt(f)
    assert.throws(()=>store.commit(envelope(f)),String(corrupt))
  }
  assert.equal(store.status().updatedAt,null)
  assert.equal(store.read('edition'),null)
})

test('a fresh peer need not wait for a stalled sibling and the fastest equal version wins',async()=>{
  const now=Date.now(),fresh={updatedAt:new Date(now-3000).toISOString()}
  let finish
  const late=new Promise(resolve=>{finish=resolve})
  const read=name=>name==='enam'?null:name==='wnam'?late:fresh
  const chosen=await select('enam',read,now,500)
  finish(fresh)
  assert.equal(chosen.node,'weur')
  const same=await select('enam',name=>name==='enam'?null:name==='wnam'?
    new Promise(resolve=>setTimeout(()=>resolve(fresh),4)):fresh,now)
  assert.equal(same.node,'weur')
})

test('SQLite atomically replaces multi-chunk editions, blocks stale writes and removes retired photos',t=>{
  const {db,storage,store}=region(t)
  const feed=JSON.parse(publication(30000).payload)
  feed.stories[20].body='页面'.repeat(180000)
  const first=envelope(feed),second=publication(5000,[])
  assert.ok(Buffer.byteLength(first.payload)>1000000)
  const other='safe-'+'9'.repeat(64)
  const status=store.commit(first,{[photo]:jpeg,[other]:jpeg,'private-avatar':jpeg})
  assert.equal(status.photos,1)
  assert.deepEqual(status.missing,[])
  assert.deepEqual(new ReplicaStore(storage).read('edition'),first)
  assert.deepEqual(Buffer.from(store.read(photo).bytes),jpeg)
  assert.equal(store.read(other),null)
  assert.equal(store.read('private-avatar'),null)
  assert.equal(store.read('edition',Date.parse(first.updatedAt)+maxAge),null)
  assert.throws(()=>store.commit({...first,digest:'1'.repeat(64)}))
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON pictures BEGIN SELECT RAISE(ABORT,'test rollback'); END")
  assert.throws(()=>store.commit(second),/test rollback/)
  assert.deepEqual(store.read('edition'),first)
  assert.ok(store.read(photo))
  db.exec('DROP TRIGGER fail')
  store.commit(second)
  assert.deepEqual(store.read('edition'),second)
  assert.equal(db.prepare('SELECT count(*) n FROM body').get().n,1)
  assert.equal(store.status().photos,0)
  assert.equal(store.read(photo),null)
  assert.throws(()=>store.commit(first))
  assert.deepEqual(store.read('edition'),second)
  db.exec("UPDATE body SET chunk=x'1234'")
  assert.throws(()=>store.read('edition'))
})

test('a disconnected replica catches up on the next check using a healthy sibling, without origin downloads',async t=>{
  const nodes=Object.fromEntries(regions.map(name=>[name,region(t)]))
  const old=publication(200000,[]),current=publication()
  nodes.oc.store.commit(old)
  let offline=true,originReads=0
  const providers={
    node(name){
      if(name==='oc'&&offline)throw Error('Node unreachable')
      return nodes[name].server
    },
    origin(){originReads++;throw Error('Origin unreachable')},
    photo(){originReads++;throw Error('Origin unreachable')}
  }
  const changes={['photos/'+photo]:jpeg.toString('base64'),'photos/private-avatar':'private'}
  assert.equal(await distribute({},current.updatedAt,current,changes,providers),regions.length-1)
  assert.deepEqual(nodes.oc.store.read('edition'),old)
  offline=false
  assert.equal(await distribute({},current.updatedAt,undefined,{},providers),regions.length)
  assert.equal(originReads,0)
  for(const {store} of Object.values(nodes)){
    assert.deepEqual(store.read('edition'),current)
    assert.deepEqual(Buffer.from(store.read(photo).bytes),jpeg)
    assert.equal(store.read('private-avatar'),null)
  }
  assert.equal(await distribute({},old.updatedAt,old,{},providers),0)
  assert.deepEqual(nodes.oc.store.read('edition'),current)
  assert.throws(()=>nodes.oc.server.repair(old.updatedAt,old.digest,{[photo]:jpeg}))
  nodes.oc.db.exec("UPDATE body SET chunk=x'1234'")
  assert.throws(()=>nodes.oc.server.audit(true))
  assert.equal(nodes.oc.server.read('version'),null)
  assert.equal(await distribute({},current.updatedAt,undefined,{},providers),regions.length)
  assert.deepEqual(nodes.oc.server.read('edition'),current)
  assert.equal(nodes.oc.server.audit(true).verifiedPhotos,1)
  assert.equal(originReads,0)
})

test('a reconstructed digest cannot authorize a fake publisher or a private post',async t=>{
  const {server,store}=region(t)
  for(const replacement of [{source:'FAKE'},{url:'https://private.example.org/',source:'BBC News'}]){
    const feed=JSON.parse(publication().payload)
    Object.assign(feed.stories[12],replacement)
    const e=envelope(feed)
    assert.throws(()=>server.commit(e,{}))
    assert.equal(await distribute({},e.updatedAt,e,{}, {node:()=>server,photo:()=>null}),0)
    assert.equal(store.read('version'),null)
  }
  const feed=JSON.parse(publication().payload)
  feed.stories[12].kind='original'
  const e=envelope(feed)
  await assert.rejects(distribute({},e.updatedAt,e,{}, {node:()=>server,photo:()=>null}))
  assert.equal(store.read('version'),null)
})

test('the top ten must match approved stories even when object keys are reordered',t=>{
  const {server}=region(t)
  const feed=JSON.parse(publication().payload)
  const reordered=record=>Object.fromEntries(Object.entries(record).reverse())
  feed.top[0]=reordered(feed.top[0])
  feed.top[0].review=reordered(feed.top[0].review)
  assert.deepEqual(inspect(envelope(feed)),[photo])
  for(const replacement of [{source:'FAKE'},{url:'https://private.example.org/'},
      {title:'Substituted headline'},{imageURL:'/media/safe-'+'1'.repeat(64)}]){
    const edited=structuredClone(feed)
    Object.assign(edited.top[0],replacement)
    assert.throws(()=>server.commit(envelope(edited),{}),JSON.stringify(replacement))
  }
  assert.equal(server.read('version'),null)
})

test('replicas detect damaged cover bytes and accept a valid same-edition repair',t=>{
  const {db,server,store}=region(t)
  const e=publication()
  store.commit(e,{[photo]:jpeg})
  assert.equal(server.audit(true).verifiedPhotos,1)
  db.exec("UPDATE pictures SET jpeg=x'ffd81122'")
  assert.equal(server.audit(true),null)
  assert.equal(store.read(photo),null)
  assert.deepEqual(store.status().missing,[photo])
  server.repair(e.updatedAt,e.digest,{[photo]:jpeg})
  assert.deepEqual(Buffer.from(store.read(photo).bytes),jpeg)
  assert.deepEqual(store.status().missing,[])
})

test('the regional cache only stores approved JPEGs, strips reader headers and verifies hits',async t=>{
  const {store}=region(t)
  const edition=publication()
  store.commit(edition,{[photo]:jpeg})
  for(const path of ['/feed','/library','/profile','/comments','/_ops/regions','/_onair/cache/v1/'+photo,
     '/media/avatar','/media/safe-01','/photos/private.json','/media/'+photo+'/user','/photos/'+photo]){
    assert.equal(readKey(path),undefined,path)
  }
  const pending=[],writes=[],lookups=[],reads=[]
  let cached
  const cache={
    async match(req){lookups.push(req);return cached?.clone()},
    async put(req,res){writes.push(req);cached=res}
  }
  const original=Object.getOwnPropertyDescriptor(globalThis,'caches')
  Object.defineProperty(globalThis,'caches',{configurable:true,value:{default:cache}})
  t.after(()=>{
    if(original)Object.defineProperty(globalThis,'caches',original)
    else delete globalThis.caches
  })
  const env={REGIONS:{
    idFromName:id=>id,
    get:id=>({read(key){reads.push({id,key});return store.read(key)}})
  }}
  const ctx={waitUntil:promise=>pending.push(promise)}
  const request=async path=>{
    const req=new Request('https://regional.example.org'+path,{headers:{
      Authorization:'Bearer private-reader','X-Newsman-Preview':'private-ticket'
    }})
    req.cf={country:'JP',continent:'AS'}
    const response=await regionalResponse(req,env,ctx,readKey(path))
    await Promise.all(pending.splice(0))
    return response
  }
  for(const [path,expected] of [
    ['/edition/updatedAt.json',edition.updatedAt],['/edition.json',edition],['/photos/'+photo+'.json',jpeg.toString('base64')]
  ]){
    const response=await request(path)
    assert.equal(response.headers.get('Cache-Control'),'private, no-store')
    assert.equal(response.headers.get('X-OnAir-Replica'),'apac-ne')
    assert.deepEqual(await response.json(),expected)
  }
  assert.equal(lookups.length+writes.length,0)
  reads.length=0
  const path='/media/'+photo
  const first=await request(path)
  assert.equal(first.headers.get('X-OnAir-Cache'),'miss')
  assert.equal(first.headers.get('Content-Type'),'image/jpeg')
  assert.match(first.headers.get('Cache-Control'),/^private/)
  assert.ok(Buffer.from(await first.arrayBuffer()).equals(jpeg))
  assert.equal(writes.length,1)
  assert.equal(cached.headers.get('Cache-Control'),'public, max-age=90')
  assert.equal(cached.headers.get('X-OnAir-Edition'),edition.updatedAt)
  const hit=await request(path)
  assert.equal(hit.headers.get('X-OnAir-Cache'),'hit')
  assert.equal(hit.headers.get('Cache-Control'),first.headers.get('Cache-Control'))
  assert.ok(Buffer.from(await hit.arrayBuffer()).equals(jpeg))
  assert.deepEqual(reads,[{id:'live-v1/apac-ne',key:photo}])
  assert.equal(lookups.length,2)
  for(const entry of [...lookups,...writes]){
    assert.equal(entry.url,'https://regional.example.org/_onair/cache/v1/'+photo)
    assert.deepEqual([...entry.headers],[])
  }
  cached=new Response(Uint8Array.of(255,216,19,22),{headers:cached.headers})
  const repaired=await request(path)
  assert.equal(repaired.headers.get('X-OnAir-Cache'),'miss')
  assert.ok(Buffer.from(await repaired.arrayBuffer()).equals(jpeg))
  assert.equal(writes.length,2)
  store.commit(publication(100,[]))
  cached.headers.set('X-OnAir-Edition',stamp(maxAge+1000))
  assert.equal(await request(path),null)
  assert.equal(writes.length,2)
})

test('the gateway checks preview tickets before reads and routes a private write exactly once',async t=>{
  const {server}=region(t)
  const e=publication()
  server.commit(e,{[photo]:jpeg})
  const ticket='p'.repeat(48)
  const access={'X-Newsman-Preview':ticket}
  const writes=[],reads=[]
  const env={
    CLIENT_TICKET:ticket,
    REGIONS:{idFromName:id=>id,get(id){reads.push(id);return server}},
    COMMUNITY:{idFromName:id=>id,get(id){
      return {fetch(req){writes.push({id,req});return new Response(null,{status:204})}}
    }}
  }
  const request=(path,headers=access,method='GET')=>new Request('https://regional.example.org'+path,{headers,method})
  for(const [req,status] of [
    [request('/edition.json',{}),403],[request('/media/'+photo,{}),403],[request('/feed',{}),403],
    [request('/_ops/regions'),403],[request('/_ops/failover'),403],[request('/_ops/peers'),403],[request('/manage/reports'),404],
    [request('/edition.json?private=1'),400],[request('/edition.json',access,'POST'),405]
  ]){
    const response=await gateway.fetch(req,env,{})
    assert.equal(response.status,status,req.url)
    assert.equal(response.headers.get('Cache-Control'),'private, no-store')
  }
  assert.equal(writes.length+reads.length,0)
  const publicationResponse=await gateway.fetch(request('/edition.json'),env,{})
  assert.deepEqual(await publicationResponse.json(),e)
  assert.deepEqual(reads,['live-v1/enam'])
  const req=request('/comments',{...access,Authorization:'Bearer reader'},'POST')
  assert.equal((await gateway.fetch(req,env,{})).status,204)
  assert.equal(writes.length,1)
  assert.equal(writes[0].id,'live-v1')
  assert.equal(writes[0].req,req)
  assert.equal(reads.length,1)
})
