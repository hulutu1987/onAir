import {firebaseTarget} from '../firebase-target.mjs'
import {Buffer} from 'node:buffer'
import {inspect,regions,checkedPhoto} from './replicas.mjs'
import {replica,deadline} from './routing.mjs'
import {approvedCover} from '../community/edition.mjs'

async function across(names,op){
  const pairs=await Promise.all(names.map(async name=>{
    try{return [name,await deadline(()=>op(name),7500)]}catch{return [name,null]}
  }))
  return Object.fromEntries(pairs)
}
async function origin(env) {
  if(!firebaseTarget(env.NEWSMAN_ENDPOINT))throw Error('Missing origin')
  const result=await fetch(env.NEWSMAN_ENDPOINT+'/edition.json',{redirect:'manual',signal:AbortSignal.timeout(7000)})
  if(!result.ok||Number(result.headers.get('content-length'))>2600000)throw Error('Read failed')
  const text=await result.text()
  if(text.length>2600000)throw Error('Oversized edition')
  return JSON.parse(text)
}

// The service binding carries the committed bytes, never an account feed.
// On a missed callback, re-use a healthy sibling before consulting Firebase.
export async function distribute(env,updatedAt,edition,changes={},providers={}){
  const node=providers.node??(name=>replica(env,name))
  const statuses=await across(regions,name=>node(name).status())
  const active=regions.filter(name=>statuses[name]?.updatedAt===updatedAt)
  const needs=regions.filter(name=>statuses[name]&&(!statuses[name].updatedAt||statuses[name].updatedAt<updatedAt))
  const repair=active.some(name=>statuses[name].missing.length)
  if(!needs.length&&!repair)return active.length
  if(!edition){
    for(const name of active){
      try{edition=await deadline(()=>node(name).read('edition'),2000);if(edition)break}catch{}
    }
    edition??=await (providers.origin??origin)(env)
  }
  if(edition.updatedAt!==updatedAt)return 0
  const images=inspect(edition)
  const fresh={}
  for(const id of images){
    const raw=changes['photos/'+id]
    if(typeof raw==='string'){
      const jpeg=Buffer.from(raw,'base64')
      if(checkedPhoto(id,jpeg))fresh[id]=jpeg
    }
  }
  if(needs.length)Object.assign(statuses,await across(needs,name=>node(name).commit(edition,fresh)))
  const targets=regions.filter(name=>statuses[name]?.updatedAt===updatedAt && statuses[name].digest===edition.digest)
  const missing=[...new Set(targets.flatMap(name=>statuses[name].missing))]
  // Bootstrap in bounded batches, prioritising the home photos in manifest
  // order. A cold region never requires a second download of every photo.
  const pending=images.filter(id=>missing.includes(id)).slice(0,12)
  for(let i=0;i<pending.length;i+=4){
    const chunk=pending.slice(i,i+4)
    const photos=await across(chunk,async id=>{
      const sibling=targets.find(n=>!statuses[n].missing.includes(id))
      if(sibling){
        try{
          const data=await deadline(()=>node(sibling).read(id),2000)
          if(checkedPhoto(id,data?.bytes))return data.bytes
        }catch{}
      }
      return (providers.photo??approvedCover)(env,id)
    })
    const fixes=targets.filter(n=>chunk.some(id=>photos[id]&&statuses[n].missing.includes(id)))
    Object.assign(statuses,await across(fixes,name=>{
      const pictures=Object.fromEntries(chunk.filter(id=>photos[id]&&statuses[name].missing.includes(id)).map(id=>[id,photos[id]]))
      return node(name).repair(updatedAt,edition.digest,pictures)
    }))
    if(fixes.some(n=>!statuses[n]))break
  }
  return targets.filter(n=>statuses[n]?.missing.length===0).length
}
