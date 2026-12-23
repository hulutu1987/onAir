import {databaseURL} from '../firebase-target.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {changes,cloudOnly,sync} from '../live.mjs'
import {formatEdition} from '../edition.mjs'
import {articleID} from '../feeds/parse.mjs'
import {makeNewsRefresh,makeServer} from '../server.mjs'
import {Store} from '../store.mjs'

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'newsman-switch-'))
  const store=new Store(':memory:')
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const write=(name,data)=>writeFileSync(join(dir,name),JSON.stringify(data))
  const marker=enabled=>write('cloud-only.json',{enabled})
  return {dir,store,marker,write}
}

function edition(ageSeconds) {
  const updatedAt=new Date(Date.now()-ageSeconds*1000).toISOString()
  const url=i=>'https://www.bbc.co.uk/news/articles/'+i
  const stories=Array.from({length:10},(_,i)=>({
    id:articleID(url(i)), source:'BBC News', title:'Report '+i, summary:'A local test',
    topic:'国际', region:'全球', url:url(i), publishedAt:updatedAt, body:'',
    review:{safety:'passed',sourceStatus:'matched'}, ranking:{version:2,home:true},
    score:10-i,englishRank:i+1,related:[]
  }))
  return formatEdition({updatedAt,lastAttemptAt:updatedAt,stories,feedCount:5})
}

// Call the same handler used by the paired HTTPS wrapper, without opening a port.
function reader(store) {
  const handle=makeServer(store).listeners('request')[0]
  const {token}=store.session()
  return async(url='/feed',auth=token)=>{
    const res={statusCode:200,setHeader(){},end(data){this.body=JSON.parse(data)}}
    await handle({method:'GET',url,headers:{authorization:'Bearer '+auth},readableEnded:true},res)
    return {status:res.statusCode,...res.body}
  }
}

const fakeCloud=databaseURL+'/v1/'+'a'.repeat(48)

test('cloud-only skips the local job before reading state and keeps the cloud exporter available',async t=>{
  const {dir,marker,write}=fixture(t)
  assert.equal(await cloudOnly(dir),false)
  marker(false)
  assert.equal(await cloudOnly(dir),false)
  writeFileSync(join(dir,'cloud-only.json'),'{')
  assert.equal(await cloudOnly(dir),true)
  marker(true)
  const feed=edition(30)
  assert.equal(await sync(feed,dir),null)
  assert.equal(changes(feed).change.edition.updatedAt,feed.updatedAt)
  write('status.json',{untouched:true})
  // Invalid history also prevents network access if the early return regresses.
  writeFileSync(join(dir,'seen.json'),'{')
  const script=fileURLToPath(new URL('../live.mjs',import.meta.url))
  const output=execFileSync(process.execPath,[script],{cwd:dir,encoding:'utf8',timeout:10000})
  assert.deepEqual(JSON.parse(output),{skipped:'cloud-only'})
  assert.deepEqual(JSON.parse(readFileSync(join(dir,'status.json'),'utf8')),{untouched:true})
})

test('cloud-only readers ignore current.json, keep prior data during delays, then import fresh cloud news',async t=>{
  const {dir,marker,write,store}=fixture(t)
  marker(true)
  const old=edition(1200), local=edition(120), fresh=edition(30)
  store.importNews(old.stories,old.updatedAt,old.editionStatus,old.wire)
  write('current.json',local)
  let calls=0, collected=0, offline=false, version=edition(800).updatedAt
  const endpoint=fakeCloud
  const request=async url=>{
    calls++
    if(offline) throw Error('unavailable')
    if(url===endpoint+'/edition/updatedAt.json')return Response.json(version)
    assert.equal(url,endpoint+'/edition.json')
    return Response.json(changes(fresh).change.edition)
  }
  const refresh=makeNewsRefresh(store,{shared:dir,request,collect:async()=>{collected++;return local}})
  await refresh() // Missing cloud config must not start a fallback collection.
  assert.equal(store.updatedAt,old.updatedAt)
  write('newsman-cloud.json',{endpoint})
  await refresh() // Cloud data is too old to import.
  assert.equal(store.updatedAt,old.updatedAt)
  rmSync(join(dir,'current.json'))
  offline=true
  await refresh()
  assert.equal(store.updatedAt,old.updatedAt)
  offline=false
  version=fresh.updatedAt
  await refresh()
  await refresh() // Only an updatedAt read for an unchanged edition.
  assert.equal(store.updatedAt,fresh.updatedAt)
  assert.equal(calls,5)
  assert.equal(collected,0)
})

test('legacy fallbacks remain available without the marker, including after rolling back',async t=>{
  const {dir,marker,store,write}=fixture(t)
  const local=edition(60), direct=edition(10)
  let collected=0
  const refresh=makeNewsRefresh(store,{shared:dir,collect:async()=>{collected++;return direct}})
  write('current.json',local)
  await refresh()
  assert.equal(store.updatedAt,local.updatedAt)
  rmSync(join(dir,'current.json'))
  marker(true)
  await refresh()
  assert.equal(collected,0)
  marker(false)
  await refresh()
  assert.equal(collected,1)
  assert.equal(store.updatedAt,direct.updatedAt)
})

test('a collection already in progress at handoff cannot replace the last working edition',async t=>{
  const {dir,marker,store}=fixture(t)
  const previous=edition(120)
  store.importNews(previous.stories,previous.updatedAt,previous.editionStatus,previous.wire)
  const refresh=makeNewsRefresh(store,{shared:dir,collect:async()=>{marker(true);return edition(30)}})
  await refresh()
  assert.equal(await cloudOnly(dir),true)
  assert.equal(store.updatedAt,previous.updatedAt)
})

test('idle polls use no Firebase reads until an authenticated feed request; renewed activity lasts three minutes',async t=>{
  const {dir,marker,store,write}=fixture(t)
  marker(true)
  write('newsman-cloud.json',{endpoint:fakeCloud})
  let time=Date.now(), data=edition(120), versions=0, downloads=0
  t.mock.method(Date,'now',()=>time)
  const read=reader(store)
  const refresh=makeNewsRefresh(store,{shared:dir,request:async url=>{
    if(url.endsWith('/edition/updatedAt.json')) {versions++;return Response.json(data.updatedAt)}
    downloads++
    return Response.json(changes(data).change.edition)
  }})
  const tick=()=>refresh({background:true})
  await refresh() // Startup sync still works.
  assert.equal(store.updatedAt,data.updatedAt)
  await tick()
  assert.equal((await read('/health')).status,200)
  assert.equal((await read('/feed','invalid')).status,401)
  await tick()
  assert.deepEqual([versions,downloads],[1,1])
  time+=3600000
  data=edition(10)
  await tick()
  assert.deepEqual([versions,downloads],[1,1])
  const responses=await Promise.all([read(),read(),read()])
  assert.ok(responses.every(page=>page.status===200 && page.updatedAt===data.updatedAt))
  assert.deepEqual([versions,downloads],[2,2])
  time+=179999
  await tick()
  await read() // Renews the window without an extra check.
  time+=179999
  await tick()
  assert.deepEqual([versions,downloads],[4,2])
  time+=1
  data=edition(5)
  await tick()
  assert.deepEqual([versions,downloads],[4,2])
  assert.equal((await read()).updatedAt,data.updatedAt)
  assert.deepEqual([versions,downloads],[5,3])
})

test('slow wake-up returns the cached feed, joins a pending import and completes it without a second download',async t=>{
  const {dir,marker,store,write}=fixture(t)
  marker(true)
  write('newsman-cloud.json',{endpoint:fakeCloud})
  const old=edition(900), fresh=edition(15)
  store.importNews(old.stories,old.updatedAt,old.editionStatus,old.wire)
  const {promise,resolve}=Promise.withResolvers()
  let versions=0, downloads=0
  const refresh=makeNewsRefresh(store,{shared:dir,wakeTimeout:25,request:async url=>{
    if(url.endsWith('/edition/updatedAt.json')) {versions++;return Response.json(fresh.updatedAt)}
    downloads++
    await promise
    return Response.json(changes(fresh).change.edition)
  }})
  const read=reader(store)
  const importing=refresh()
  const fallback=await read()
  assert.equal(fallback.updatedAt,old.updatedAt)
  assert.equal(fallback.top.length,10)
  resolve()
  await importing
  assert.equal((await read()).updatedAt,fresh.updatedAt)
  assert.deepEqual([versions,downloads],[1,1])
})

test('unreachable cloud after idle keeps the cached feed; disabling cloud-only restores periodic sync',async t=>{
  const {dir,marker,store,write}=fixture(t)
  marker(true)
  write('newsman-cloud.json',{endpoint:fakeCloud})
  const old=edition(900), local=edition(5)
  store.importNews(old.stories,old.updatedAt,old.editionStatus,old.wire)
  write('current.json',local)
  let calls=0,time=Date.now()
  t.mock.method(Date,'now',()=>time)
  const refresh=makeNewsRefresh(store,{shared:dir,request:async()=>{calls++;throw Error('offline')}})
  const read=reader(store)
  assert.equal((await read()).updatedAt,old.updatedAt)
  time+=180000
  await refresh({background:true})
  assert.equal(calls,1)
  marker(false)
  await refresh({background:true})
  assert.equal(store.updatedAt,local.updatedAt)
  assert.equal((await read()).updatedAt,local.updatedAt)
  assert.equal(calls,2)
})
