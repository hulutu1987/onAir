import {imagesRestrictedByHeaders} from '../feeds/publisher-images.mjs'
import {isAllowedRequest} from './collect.mjs'

const batchSize=5, maxBatchCalls=32, maxReads=116
const limits={HEAD:0,GET:2_500_000}

// A fetcher only accepts fixed public sources. Do not relay response cookies,
// authorization, errors, redirect bodies or other sensitive headers across RPC.
async function fetchOne({url,method,accept},request) {
  if(!isAllowedRequest(url,{method}) || !Object.hasOwn(limits,method)) return {error:'Denied'}
  const headers={'User-Agent':'newsman/1.0 (news reader)'}
  if(typeof accept==='string' && /^[a-zA-Z0-9, /*+_-]{1,120}$/.test(accept)) headers.Accept=accept
  try {
    const res=await request(url,{method,headers,redirect:'manual',signal:AbortSignal.timeout(method==='HEAD'?3500:7000)})
    if(method==='HEAD' || !res.ok || [204,205].includes(res.status)) {
      await res.body?.cancel()
      return {status:res.status,location:method==='HEAD'?res.headers.get('location')?.slice(0,1600):null}
    }
    let size=0
    const pieces=[]
    const maximum=url.startsWith('https://news.sina.com.cn/') && url.endsWith('.shtml')?70_000:limits.GET
    for await(const part of res.body) {
      if(size+part.byteLength>maximum) {
        if(maximum===limits.GET) return {error:'Oversize'}
        pieces.push(part.slice(0,maximum-size))
        size=maximum
        break
      }
      pieces.push(part)
      size+=part.byteLength
    }
    const data=new Uint8Array(size)
    let pos=0
    for(const part of pieces) {data.set(part,pos);pos+=part.byteLength}
    const restrict=imagesRestrictedByHeaders(res.headers)
    return {status:res.status,data,restrict}
  } catch(error) {
    return {error:error?.name==='TimeoutError'?'TimeoutError':'Unavailable'}
  }
}

export function fetchBatch(rows,request=fetch) {
  if(!Array.isArray(rows)||rows.length<1||rows.length>batchSize) throw Error('Invalid batch')
  return Promise.all(rows.map(row=>fetchOne(row,request)))
}

export function partitionedRequest(dispatch) {
  let pending=[],calls=0,reads=0,timer
  function flush() {
    if(timer) clearTimeout(timer)
    timer=undefined
    if(!pending.length) return
    const batch=pending
    pending=[]
    if(++calls>maxBatchCalls) {
      for(const p of batch) p.reject(Error('Shard limit'))
      return
    }
    const index=calls-1
    Promise.resolve().then(()=>dispatch(batch.map(p=>p.row),index)).then(results=>{
      for(const [i,p] of batch.entries()) {
        const result=results?.[i]
        if(!result || result.error) {
          const error=Error('Source unavailable')
          if(result?.error==='TimeoutError') error.name='TimeoutError'
          p.reject(error)
          continue
        }
        try {
          p.resolve(new Response(result.data??null,{status:result.status,
            headers:result.location?{location:result.location}:result.restrict?{'X-Robots-Tag':'noimageindex'}:{}}))
        } catch {p.reject(Error('Invalid source response'))}
      }
    }).catch(()=>{ for(const p of batch) p.reject(Error('Shard unavailable')) })
  }
  return (url,init={})=>new Promise((resolve,reject)=>{
    if(++reads>maxReads || !isAllowedRequest(url,init)) throw Error('Read unavailable')
    pending.push({row:{url:String(url),method:init.method??'GET',accept:new Headers(init.headers).get('accept')},resolve,reject})
    if(pending.length>=batchSize) flush()
    else timer??=setTimeout(flush,60)
  })
}
