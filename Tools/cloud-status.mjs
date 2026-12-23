// Read-only operational check. Outputs counts and UTC times, never the endpoint
// or a Firebase access token. Optional operator access reveals both heartbeats.
import {readFileSync} from 'node:fs'
import {target} from '../Service/live.mjs'
import {validWire} from '../Service/feeds/wire.mjs'
import {operatorHealth,trendHealth} from '../Service/edge/health.mjs'
const privateFile=new URL('../.build-live/cloud/newsman-cloud.json',import.meta.url)
const endpoint=process.env.NEWSMAN_ENDPOINT??JSON.parse(readFileSync(privateFile,'utf8')).endpoint
target(endpoint)
async function read(path,token){
  try {
    const res=await fetch(endpoint+'/'+path+'.json',{redirect:'error',signal:AbortSignal.timeout(20000),
      headers:token?{Authorization:'Bearer '+token}:{}})
    if(!res.ok){await res.body?.cancel();throw Error()}
    return res.json()
  } catch {throw Error('Could not read '+path)}
}

async function status(retry=true){
  const edition=await read('edition')
  const feed=JSON.parse(edition.payload)
  const timestamp=Date.parse(edition.updatedAt)
  if(!Number.isFinite(timestamp) || timestamp>Date.now()+30000 || edition.updatedAt!==feed.updatedAt ||
      feed.top.length!==10 || !feed.wire?.length || !validWire(feed.wire,timestamp) ||
      feed.stories.length<40 || !feed.stories.every(s=>s.review?.safety==='passed')) throw Error('Edition failed checks')
  const s=feed.editionStatus, seconds=Math.round((Date.now()-timestamp)/1000)
  const summary={checkedAt:new Date().toISOString(),publisher:s.publisher??'legacy',updatedAt:feed.updatedAt,
    ageSeconds:seconds,newestTop:new Date(Math.max(...feed.top.map(x=>Date.parse(x.publishedAt)))).toISOString(),
    feeds:s.feedCount,sources:s.sourceCount,stories:feed.stories.length,home:feed.top.length,
    bulletins:feed.wire.length,delayed:seconds>=900}
  if(process.argv.includes('--operators')) {
    const {serverIdentity}=await import('../Service/deploy/identity.mjs')
    const token=await serverIdentity()
    const [mode,primary,standby,last]=await Promise.all(
      ['mode','primary','standby','last'].map(key=>read('edge/'+key,token)))
    if(retry && last?.updatedAt!==edition.updatedAt)return status(false)
    Object.assign(summary,operatorHealth({mode,primary,standby,last},summary))
    summary.trends=trendHealth(last,feed)
    if(process.argv.includes('--require-trends') && !summary.trends.healthy)process.exitCode=2
    if(!summary.healthy)process.exitCode=2
  }
  if(summary.delayed || !['edge-primary','edge-standby'].includes(summary.publisher)){
    summary.healthy=false
    process.exitCode=2
  }
  console.log(JSON.stringify(summary,null,2))
}
status().catch(()=>{console.error('Unable to verify the cloud edition or operator status.');process.exitCode=1})
