import {snapshot,holdMs} from './front.mjs'
import {Buffer} from 'node:buffer'
import {gzipSync,gunzipSync} from 'node:zlib'
import {channelChanges} from '../feeds/channels.mjs'
import {validWire} from '../feeds/wire.mjs'
import {xLink} from '../feeds/x-source.mjs'
import {database} from './database.mjs'
import {collect} from './collect.mjs'
import {photoBatch} from './photos.mjs'
import {createHash} from 'node:crypto'

const iso=()=>new Date().toISOString()
const interval=85_000, takeover=145_000, ttl=150_000, reserve=20_000
const roles=['primary','standby']
const versionPath='edition/updatedAt', leasePath='edge/lease'
const recent=(seen,now)=>[...seen].filter(([id,stamp])=>{
  const age=now-Date.parse(stamp)
  return /^feed-[a-f0-9]{24}$/.test(id) && age>=0 && age<7*86400000
}).sort((a,b)=>Date.parse(b[1])-Date.parse(a[1])).slice(0,20000)

// Keep the last successful wire, original timestamps and incremental revisions
// together. A new instance can recover from Firebase with a single small read.
function pack(feed,seen,channelVersions,photos) {
  const version=feed.updatedAt
  const data={seen:Object.fromEntries(recent(seen,Date.parse(version))),wire:feed.wire,channelVersions,photos,home:snapshot(feed)}
  return {version,packed:gzipSync(Buffer.from(JSON.stringify(data))).toString('base64')}
}

function unpack(state,version) {
  if(state?.version!==version || typeof state.packed!=='string' || state.packed.length>3_000_000) return
  try {
    const {seen,wire,channelVersions,photos,home}=JSON.parse(gunzipSync(Buffer.from(state.packed,'base64'),
      {maxOutputLength:4_000_000}).toString('utf8'))
    if(!validWire(wire,Date.parse(version)) || !channelVersions || !seen) return
    return {seen:new Map(Object.entries(seen)),wire,channelVersions,photos,home}
  } catch {return}
}

// Keep only page verdicts from an incomplete rotation. Use the probe time,
// never the retry time. planReading checks the exact source, URL and title
// again and applies the same expiry before accepting a route.
const retryKey='readingRetry'
function retryChecks(checks,now=Date.now()) {
  const rows=Object.entries(checks??{}).filter(([key,value])=>
    /^[a-f0-9]{64}$/.test(key) && typeof value?.ok==='boolean' &&
    Number.isSafeInteger(value.at) && value.at<=now && now-value.at<(value.ok?25:12)*60000)
  // Bound both counters so even a failed rotation with many linked posts
  // fits in one local storage value. Never retain HTML, snippets or headers.
  let linksLeft=256
  const result={}
  for(const [key,{at,ok,figureLinks}] of rows.sort((a,b)=>b[1].at-a[1].at).slice(0,512)) {
    const item=result[key]={at,ok}
    if(!ok || !linksLeft || !Array.isArray(figureLinks))continue
    const links=figureLinks.slice(0,8).filter(url=>typeof url==='string'&&xLink(url)===url).slice(0,linksLeft)
    if(links.length)item.figureLinks=links
    linksLeft-=links.length
  }
  return result
}

async function readRetry(storage,version) {
  try {
    const saved=await storage.get(retryKey)
    if(!saved)return
    if(saved.version===version) {
      const checks=retryChecks(saved.checks)
      if(Object.keys(checks).length)return checks
    }
    await storage.delete?.(retryKey)
  } catch {} // A local cache miss must never stop the next collection.
}

async function recover(db,storage,prior) {
  const empty={seen:new Map(),wire:[],channelVersions:{}}
  if(!prior) return empty
  let cached
  try {cached=await storage?.get('editionState')} catch {}
  const local=unpack(cached,prior)
  if(local) return local
  const state=await db.get('edge/state')
  const restored=unpack(state,prior)
  if(restored) {
    try {await storage?.put('editionState',state)} catch {}
    return restored
  }
  // First publication after migration or after a legacy writer. No old
  // channel revisions are trusted, so the next commit refreshes all channels.
  const old=await db.get('edition')
  const feed=JSON.parse(old.payload)
  if(old.updatedAt!==prior || feed.updatedAt!==prior) throw Error('Changed edition')
  empty.wire=feed.wire??[]
  empty.home=snapshot(feed)
  for(const row of [...feed.stories,...empty.wire]) empty.seen.set(row.id,row.publishedAt)
  return empty
}

function validate(feed,prior) {
  const {updatedAt,editionStatus:s,stories,top,wire}=feed
  const now=Date.now(), time=Date.parse(updatedAt)
  const since=s.homeSince?Date.parse(s.homeSince):now
  if(!(since<=now && (!s.homeSince || Date.parse(s.homeRefreshAfter)===since+holdMs)) ||
      !(time<=now && (!prior || time>Date.parse(prior))) ||
      !(Math.max(...top.map(x=>Date.parse(x.publishedAt)))>=since-holdMs-90000) ||
      !(s.feedCount>=10 && s.sourceCount>=8 && stories.length>=40 && stories.length<=160) ||
      !stories.every(x=>x.review?.safety==='passed' && x.review?.sourceStatus==='matched') ||
      ![top,stories.filter(x=>x.englishRank)].every(rows=>rows.length===10 && new Set(rows.map(x=>x.url)).size===10) ||
      !validWire(wire,time) || !wire.length || s.wireCount!==wire.length) throw Error('Rejected edition')
}

export async function run({env,role,trigger,request,check,storage,db=database(env),collector=collect}) {
  if(!roles.includes(role) || !['cron','alarm'].includes(trigger)) throw Error('Invalid schedule')
  let stage='mode', mode, prior, owner, releaseTag, uncertain=false
  const report=async (status,extra={})=>{
    const record={at:iso(),role,trigger,status,updatedAt:prior??null,...extra}
    await db.put('edge/'+role,record)
    return record
  }
  try {
    mode=await db.get('edge/mode')
    if(!['probe','active',...roles].includes(mode)) return
    stage='version'
    prior=await db.get(versionPath)
    const age=prior ? Date.now()-Date.parse(prior) : Infinity
    if(roles.includes(mode)) {
      if(role!==mode) return await report('waiting')
      const last=await db.get('edge/last')
      if(last?.mode===mode && last.updatedAt===prior) return await report('fresh')
    } else if(mode==='active') {
      if(age<interval) return await report('fresh')
      if(role==='standby' && age<takeover) {
        const last=await db.get('edge/last')
        if(last?.role!=='standby' || last.updatedAt!==prior) return await report('waiting')
      }
    }
    if(mode!=='probe') {
      stage='lease'
      const {value,etag}=await db.readTag(leasePath)
      if(value?.until>Date.now()) return await report('busy')
      const id=crypto.randomUUID()
      const lease={owner:id,role,mode,version:prior??null,until:Date.now()+ttl}
      if(!await db.cas(leasePath,etag,lease)) return await report('busy')
      owner=id
    }
    stage='state'
    const {seen,wire,channelVersions,photos:previousPhotos,home}=await recover(db,storage,prior)
    const retry=storage&&prior?await readRetry(storage,prior):undefined
    const previousHome=retry?{rows:[],...home,checks:retry}:home
    const onReadingFailure=async checks=>{
      if(!storage||!prior)return
      try {await storage.put(retryKey,{version:prior,checks:retryChecks(checks)})} catch {}
    }
    stage='collect'
    const photos=photoBatch(previousPhotos)
    const feed=await collector({seen,previousWire:wire,previousHome,request,check,onReadingFailure,photos,env})
    stage='validation'
    validate(feed,mode==='probe'?null:prior)
    const s=feed.editionStatus
    s.publisher='edge-'+role
    const {change,versions}=channelChanges(feed,channelVersions)
    const metrics={updatedAt:feed.updatedAt,feeds:s.feedCount,stories:feed.stories.length,sources:s.sourceCount,
      wire:feed.wire.length,covers:s.coverCount??0,home:feed.top.length,changedChannels:Object.keys(change).length}
    if(mode==='probe') return await report('probed',metrics)
    stage='encode'
    const state=pack(feed,seen,versions,photos.state)
    Object.assign(change,photos.changes)
    const payload=JSON.stringify(feed)
    change.edition={updatedAt:feed.updatedAt,payload,digest:createHash('sha256').update(payload).digest('hex')}
    if(Buffer.byteLength(JSON.stringify(change.edition))>2_500_000) throw Error('Oversized edition')
    change['edge/state']=state
    change['edge/last']={mode,role,updatedAt:feed.updatedAt,...(feed.analysis?{trends:feed.analysis}:{} )}
    // Firebase does not support conditional PATCH. Reserve a bounded write
    // window and re-check the conditional lease and source version together.
    stage='recheck'
    const [current,version,{value,etag}]=await Promise.all([
      db.get('edge/mode'),db.get(versionPath),db.readTag(leasePath)
    ])
    if(value?.owner!==owner) return await report('changed')
    releaseTag=etag
    if(current!==mode || version!==prior || value.mode!==mode || (value.version??null)!==(prior??null))
      return await report('changed')
    if(!(value.until>Date.now()+reserve)) throw Error('Expired lease')
    stage='publish'
    uncertain=true
    await db.patch(change)
    stage='readback'
    if(await db.get(versionPath)!==feed.updatedAt) throw Error('Unexpected version')
    uncertain=false
    try {await storage?.put('editionState',state)} catch {}
    if(retry)try {await storage.delete?.(retryKey)} catch {}
    const result=await report('published',{...metrics,lastPublishedAt:feed.updatedAt})
    // Forward the committed body over the private service binding only.
    const newPhotos=Object.fromEntries(Object.entries(photos.changes).filter(([,value])=>typeof value==='string'))
    return {...result,publication:change.edition,newPhotos}
  } catch (error) {
    const detail=/^(?:Database|Authorization) \d{3}$/.test(error?.message)?error.message:
      error instanceof TypeError?'runtime type':error instanceof SyntaxError?'invalid data':'unavailable'
    console.warn('newsman',role,stage,detail)
    try {await report('failed',{stage})} catch {}
    throw Error('Edge publisher failed at '+stage)
  } finally {
    // On ambiguous network failure keep the lease until expiry. Never clear
    // another node's newer lease, even after a delayed or interrupted job.
    if(owner && !uncertain) {
      try {
        if(!releaseTag) {
          const lock=await db.readTag(leasePath)
          if(lock.value?.owner===owner) releaseTag=lock.etag
        }
        if(releaseTag) await db.cas(leasePath,releaseTag,null)
      } catch {}
    }
  }
}
