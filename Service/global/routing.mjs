import {Buffer} from 'node:buffer'
import {regions,photoPattern,usable,checkedPhoto} from './replicas.mjs'

const west=new Set(['AK','AZ','CA','CO','HI','ID','MT','NM','NV','OR','UT','WA','WY','AB','BC','SK','YT','NT'])
const northeast=new Set(['CN','JP','KR','TW','MN','KP'])
const europe=new Set(['IL','JO','LB','TR','CY','IQ','SY','AM','GE','KW','SA','EG'])
const neighbours={
  enam:['wnam','weur'],wnam:['enam','apac-ne'],weur:['enam','apac-se'],
  'apac-ne':['apac-se','wnam'],'apac-se':['apac-ne','oc'],oc:['apac-se','apac-ne']
}
export function preferred({country,continent,regionCode}={}) {
  if(continent==='OC')return 'oc'
  if(continent==='EU'||continent==='AF'||europe.has(country))return 'weur'
  if(continent==='AS')return northeast.has(country)?'apac-ne':'apac-se'
  if(continent==='NA'&&(west.has(regionCode)||country==='MX'))return 'wnam'
  return 'enam'
}
export function replica(env,region) {
  if(!regions.includes(region))throw Error('Unknown replica')
  const ns=env.REGIONS
  // Location hints only apply at first creation. All paths use the same hint.
  return ns.get(ns.idFromName('live-v1/'+region),{locationHint:region})
}

export async function deadline(action,ms) {
  let timer
  try{return await Promise.race([Promise.resolve().then(action),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Region unavailable')),ms)
  })])}finally{clearTimeout(timer)}
}

// One fast path, then two independent neighbours. Never speculatively send
// community writes or retry a user action. Only public media uses this race.
export async function select(region,read,now=Date.now(),ms=1200) {
  const attempt=async node=>{
    const item=await deadline(()=>read(node),ms)
    if(!item||!usable(item.updatedAt,now))throw Error('Replica not ready')
    return {node,item}
  }
  const primary=await attempt(region).catch(()=>null)
  if(primary&&now-Date.parse(primary.item.updatedAt)<155000)return primary
  // Pick the quickest equal-version peer. Give a second, newer answer a
  // short grace period, but never wait a full timeout behind a fresh answer.
  const choices=primary?[primary]:[]
  let ready
  const fresh=new Promise(resolve=>{ready=resolve})
  const responses=neighbours[region].map(async name=>{
    const answer=await attempt(name)
    choices.push(answer)
    if(now-Date.parse(answer.item.updatedAt)<155000)ready()
  })
  const all=Promise.allSettled(responses)
  await Promise.race([all,fresh])
  if(choices.some(c=>now-Date.parse(c.item.updatedAt)<155000))
    await deadline(()=>all,40).catch(()=>{})
  return choices.sort((a,b)=>b.item.updatedAt.localeCompare(a.item.updatedAt))[0]??null
}

const privacy={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer'}
const routeHeaders=(node,updatedAt)=>({...privacy,'X-OnAir-Replica':node,'X-OnAir-Edition':updatedAt})
const jpegHeaders={'Content-Type':'image/jpeg','Cache-Control':'private, max-age=86400, immutable'}
export const photoPath=path=>/^\/media\/(safe-[a-f0-9]{64})$/.exec(path)?.[1]
export function readKey(path) {
  if(path==='/edition.json')return 'edition'
  if(path==='/edition/updatedAt.json')return 'version'
  return /^\/photos\/(safe-[a-f0-9]{64})\.json$/.exec(path)?.[1]??photoPath(path)
}

// Called only after the worker has verified its own preview ticket. The
// edge cache receives a synthetic URL and only immutable approved JPEGs.
export async function regionalResponse(req,env,ctx,key) {
  const region=preferred(req.cf)
  const url=new URL(req.url)
  const isPhoto=photoPattern.test(key)
  const binary=isPhoto&&url.pathname.startsWith('/media/')
  let cache,cacheKey
  if(binary&&globalThis.caches) {
    cache=caches.default
    cacheKey=new Request(url.origin+'/_onair/cache/v1/'+key)
    const hit=await cache.match(cacheKey).catch(()=>null)
    if(hit && usable(hit.headers.get('X-OnAir-Edition'),Date.now())){
      const bytes=await hit.arrayBuffer()
      if(checkedPhoto(key,bytes)){
        const headers=new Headers(hit.headers)
        for(const [k,v] of Object.entries({...privacy,...jpegHeaders,'X-OnAir-Cache':'hit'}))headers.set(k,v)
        return new Response(bytes,{headers})
      }
    }
  }
  const best=await select(region,node=>replica(env,node).read(key))
  if(!best)return null
  const {node,item}=best
  const headers=routeHeaders(node,item.updatedAt)
  if(!isPhoto)return Response.json(key==='version'?item.updatedAt:item,{headers})
  if(!binary)return Response.json(Buffer.from(item.bytes).toString('base64'),{headers})
  if(cache) {
    const cached=new Response(item.bytes,{headers:{...headers,...jpegHeaders,'Cache-Control':'public, max-age=90'}})
    ctx.waitUntil(cache.put(cacheKey,cached).catch(()=>{}))
  }
  return new Response(item.bytes,{headers:{...headers,...jpegHeaders,'X-OnAir-Cache':'miss'}})
}
