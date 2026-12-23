// Authorised, read-only checks. Do not print private URLs or client headers.
import {firebaseTarget} from '../Service/firebase-target.mjs'
import {readFileSync} from 'node:fs'
import {setTimeout as pause} from 'node:timers/promises'
import {inspect,regions,checkedPhoto} from '../Service/global/replicas.mjs'
import {validPublishedEdition} from '../Service/published.mjs'

const local=name=>readFileSync(new URL('../.build-live/'+name,import.meta.url),'utf8').trim()
const get=async(url,headers={})=>{
  const r=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!r.ok){await r.body?.cancel();throw Error('HTTP '+r.status)}
  return r
}
async function probe(){
  const {endpoint:primary,ticket}=process.env.ONAIR_GATEWAY?{
    endpoint:process.env.ONAIR_GATEWAY,ticket:process.env.ONAIR_PREVIEW
  }:JSON.parse(local('community/device.json'))
  const origin=process.env.NEWSMAN_ENDPOINT??JSON.parse(local('cloud/newsman-cloud.json')).endpoint
  const secret=process.env.ONAIR_MONITOR??local('onair/global/monitor.key')
  if(!/^https:\/\/onair-community\.[a-z0-9-]+\.workers\.dev$/.test(primary)||
     !firebaseTarget(origin)||
     !ticket||!secret)throw Error('Configuration')
  const alternate=primary.replace('https://onair-community.', 'https://onair-global.')
  const preview={'X-Newsman-Preview':ticket}
  const op=path=>get(alternate+'/_ops/'+path,{'X-OnAir-Monitor':secret}).then(r=>r.json())
  const cloud=key=>get(origin+'/edition/'+key+'.json').then(r=>r.json())
  const [state,failover,publication,version,digest,stamp]=await Promise.all([
    op('regions'),op('failover'),get(alternate+'/edition.json',preview),
    get(alternate+'/edition/updatedAt.json',preview).then(r=>r.json()),cloud('digest'),cloud('updatedAt')])
  const edition=await publication.json()
  const images=inspect(edition),feed=JSON.parse(edition.payload)
  if(!validPublishedEdition(feed)||!feed.top.every(r=>r.imageURL)||
     new Set(feed.top.map(r=>r.imageURL)).size!==10)throw Error('Publication')
  const photo=images[0]
  async function imageCheck(entry,base){
    const reads=[]
    for(let i=0;i<2;i++){
      if(i)await pause(550)
      const start=performance.now()
      const response=await get(base+'/media/'+photo,preview)
      const data=Buffer.from(await response.arrayBuffer())
      if(!checkedPhoto(photo,data)||response.headers.get('content-type')!=='image/jpeg')throw Error('Cover')
      reads.push({replica:response.headers.get('x-onair-replica'),cache:response.headers.get('x-onair-cache'),
        bytes:data.byteLength,elapsedMs:Math.round(performance.now()-start)})
    }
    return {entry,reads}
  }
  const [jpeg,main,alt]=await Promise.all([get(alternate+'/photos/'+photo+'.json',preview).then(r=>r.json()),
    imageCheck('community',primary),imageCheck('global',alternate)])
  const peers=await op('peers')
  const matches=r=>r?.updatedAt===stamp&&r.digest===digest
  const switched=(t,name)=>matches(t)&&t.servedBy!==name&&regions.includes(t.servedBy)&&t.verifiedHomePhotos===10
  const complete=regions.every(name=>{
    const n=state.nodes.find(n=>n.name===name),t=failover.tests.find(t=>t.excluded===name)
    const peer=peers.tests.find(t=>t.excluded===name)
    return matches(n)&&n.missing===0&&n.photos===images.length&&n.verifiedPhotos===images.length&&
      switched(t,name)&&switched(peer,name)&&Number.isFinite(peer.elapsedMs)
  })
  const healthy=complete&&matches(edition)&&stamp===version&&checkedPhoto(photo,Buffer.from(jpeg,'base64'))&&
    [main,alt].every(record=>record.reads.every(r=>regions.includes(r.replica)))&&stamp===await cloud('updatedAt')
  return {healthy,origin:{updatedAt:stamp,digest},edition:{
    updatedAt:edition.updatedAt,digest:edition.digest,replica:publication.headers.get('x-onair-replica'),
    stories:feed.stories.length,wire:feed.wire.length,home:feed.top.length,images:images.length,
    homeSince:feed.editionStatus?.homeSince},...state,...failover,peers,cover:[main,alt],finishedAt:new Date()}
}
let report
for(let i=0;i<4;i++){
  try{report=await probe();if(report.healthy)break}catch{report=null}
  if(i<3)await pause(4400)
}
if(report)console.log(JSON.stringify(report,null,2))
if(!report?.healthy){
  console.error(report?'Region, origin or cover mismatch.':'Could not verify distribution. Check access and origin availability.')
  process.exitCode=1
}
