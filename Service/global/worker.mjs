import {DurableObject,WorkerEntrypoint} from 'cloudflare:workers'
import {timingSafeEqual} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {ReplicaStore,regions} from './replicas.mjs'
import {readKey,regionalResponse,replica,select,deadline} from './routing.mjs'
import {distribute} from './transfer.mjs'
import {validPublishedEdition} from '../published.mjs'

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'}
const error=status=>Response.json({error:status===403?'Private edition required.':'Unavailable.'},{status,headers})
function same(value,key){
  if(typeof key!=='string'||key.length<32||!value||value.length!==key.length)return false
  const a=Buffer.from(value),b=Buffer.from(key)
  return a.length===b.length&&timingSafeEqual(a,b)
}
export class Region extends DurableObject {
  constructor(ctx,env){
    super(ctx,env)
    this.store=new ReplicaStore(ctx.storage)
  }
  commit(edition,photos){
    // Repeat source, time, wire and story ID validation in each destination
    // before accepting either a binding push or an origin repair.
    if(!validPublishedEdition(JSON.parse(edition.payload)))throw Error('Untrusted publication')
    return this.store.commit(edition,photos)
  }
  repair(updatedAt,digest,photos){
    if(this.store.head()?.stamp!==updatedAt)throw Error('Publication changed')
    return this.store.commit({updatedAt,digest},photos)
  }
  status(){return this.store.status()}
  read(key){return this.store.read(key)}
  audit(all=false){
    const edition=this.store.read('edition')
    if(!edition)return null
    const feed=JSON.parse(edition.payload)
    const keys=new Set((all?feed.stories:feed.top).map(row=>row.imageURL?.slice(7)).filter(Boolean))
    let verified=0
    for(const id of keys)if(this.store.read(id))verified++
    if(verified!==keys.size||(!all&&verified!==10))return null
    return {updatedAt:edition.updatedAt,digest:edition.digest,verifiedPhotos:verified}
  }
  // Run from this region's network instead of the operator's point of entry.
  // Neighbours read and verify local bytes, returning only an audit summary.
  async peerCheck(first){
    const start=Date.now()
    const chosen=await exclude(this.env,first)
    return {...chosen,elapsedMs:Date.now()-start}
  }
  // Only the private monitoring route can start a diagnostic. The trace
  // reports this object's egress, never a reader's IP address or headers.
  async probe(){
    let colo=null
    for(const host of ['one.one.one.one','www.cloudflare.com']){
      try{
        const res=await fetch('https://'+host+'/cdn-cgi/trace',{redirect:'manual',signal:AbortSignal.timeout(2300)})
        const ray=res.headers.get('cf-ray')?.match(/-([a-z]{3})$/i)?.[1]
        const text=res.ok?await res.text():''
        if(!res.ok)await res.body?.cancel()
        colo=text.match(/(?:^|\s)colo=([A-Z]{3})(?:\s|$)/i)?.[1]??ray??null
        if(colo)break
      }catch{}
    }
    const verified=this.audit(true)
    const report=this.status()
    return {...report,missing:report.missing.length,colo,verifiedPhotos:verified?.verifiedPhotos??0}
  }
}

export class Distribution extends WorkerEntrypoint {
  async sync(updatedAt,edition,changes){return distribute(this.env,updatedAt,edition,changes)}
}
async function status(env){
  const nodes=await Promise.all(regions.map(async name=>{
    try{return {name,...await deadline(()=>replica(env,name).probe(),6000)}}catch{return {name,unavailable:true}}
  }))
  return Response.json({checkedAt:new Date(),nodes},{headers})
}
async function exclude(env,first){
  const read=async name=>{
    if(name===first)throw Error('Test exclusion')
    return replica(env,name).audit()
  }
  const chosen=await select(first,read)
  return {excluded:first,servedBy:chosen?.node??null,updatedAt:chosen?.item.updatedAt,digest:chosen?.item.digest,verifiedHomePhotos:chosen?.item.verifiedPhotos}
}
async function testFailover(env,fromRegion=false) {
  // Withhold each first choice only in this diagnostic call. Real reader
  // traffic is never redirected, and no replica is shut down or modified.
  const tests=await Promise.all(regions.map(async first=>{
    if(!fromRegion)return exclude(env,first)
    try{return await deadline(()=>replica(env,first).peerCheck(first),4000)}
    catch{return {excluded:first,unavailable:true}}
  }))
  return Response.json({testedAt:new Date(),tests},{headers})
}
export default {
  async fetch(req,env,ctx){
    const url=new URL(req.url)
    const path=url.pathname
    if(url.protocol!=='https:'||url.search)return error(400)
    try{
      if(path.startsWith('/_ops/')){
        if(req.method!=='GET'||!same(req.headers.get('X-OnAir-Monitor'),env.MONITOR))return error(403)
        if(path==='/_ops/regions')return await status(env)
        if(path==='/_ops/failover')return await testFailover(env)
        if(path==='/_ops/peers')return await testFailover(env,true)
        return error(404)
      }
      if(!same(req.headers.get('X-Newsman-Preview'),env.CLIENT_TICKET))return error(403)
      if(req.headers.has('Upgrade')&&path!=='/events')return error(400)
      const key=readKey(path)
      if(key){
        if(req.method!=='GET')return error(405)
        const reply=await regionalResponse(req,env,ctx,key)
        if(reply)return reply
        if(!path.startsWith('/media/'))return error(503)
      }
      if(/^\/(?:manage|_|edition|photos)/i.test(path))return error(404)
      // Both public gateways address the very same transactional community.
      // There is no user-facing relay URL and no second copy of credentials.
      return await env.COMMUNITY.get(env.COMMUNITY.idFromName('live-v1')).fetch(req)
    }catch{return error(503)}
  }
}
