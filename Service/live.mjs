import {firebaseTarget} from './firebase-target.mjs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFile,writeFile,rename,rm} from 'node:fs/promises'
import {resolve} from 'node:path'
import {homedir} from 'node:os'
import {collectEdition} from './edition.mjs'
import {readCover} from './safety.mjs'
import {channelChanges} from './feeds/channels.mjs'

const run=promisify(execFile)
const json=async file=>JSON.parse(await readFile(file,'utf8'))
const optional=async (file,fallback)=>json(file).catch(e=>{if(e.code==='ENOENT') return fallback;throw e})
// Re-read on every attempt so a running reader can switch without a restart.
// If a marker is present but unreadable, don't start a competing publisher.
export async function cloudOnly(dir) {
  if(!dir) return false
  try {return (await json(resolve(dir,'cloud-only.json')))?.enabled!==false}
  catch(error) {return error.code!=='ENOENT'}
}

async function write(file,data) {
  const tmp=file+'.'+process.pid
  await writeFile(tmp,JSON.stringify(data),{mode:0o600})
  await rename(tmp,file)
}

export function target(endpoint) {
  const destination=firebaseTarget(endpoint)
  if(!destination) throw Error('Invalid cloud destination')
  return destination
}

// A single multi-location update commits the version, content and new image bytes together.
// Keep images used by the previous edition for an hour to protect in-flight downloads.
// RTDB otherwise drops empty arrays, e.g. a report's related links.
export function changes(feed, previous={}, oldChannels={}) {
  const {updatedAt}=feed
  const manifest={}
  const {change,versions}=channelChanges(feed,oldChannels)
  change.edition={updatedAt,payload:JSON.stringify(feed)}
  for(const story of feed.stories) {
    if(!story.imageURL) continue
    const id=story.imageURL.slice(7)
    if(!previous[id] && !manifest[id]) {
      const bytes=readCover(id)
      if(!bytes) throw Error('Missing screened image')
      change['photos/'+id]=bytes.toString('base64')
    }
    manifest[id]=updatedAt
  }
  for(const [id,at] of Object.entries(previous)) {
    if(!/^safe-[0-9a-f]{64}$/.test(id) || manifest[id]) continue
    if(Date.parse(updatedAt)-Date.parse(at)<3600000) manifest[id]=at
    else change['photos/'+id]=null
  }
  return {manifest,change,versions}
}

async function remote(endpoint,resource) {
  const response=await fetch(endpoint+'/'+resource+'.json',{redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!response.ok) throw Error('Readback unavailable')
  return response.json()
}

export async function sync(feed,dir) {
  if(await cloudOnly(dir)) return null
  const {endpoint}=await json(resolve(dir,'newsman-cloud.json'))
  const {project,path}=target(endpoint)
  const firebase=resolve(dir,'firebase/node_modules/firebase-tools/lib/bin/firebase.js')
  const manifestPath=resolve(dir,'photos.json')
  const old=await optional(manifestPath,{})
  const version=await remote(endpoint,'edition/updatedAt')
  if(version && !(Date.parse(version)<Date.parse(feed.updatedAt))) throw Error('Stale update')
  const same=version && old.version===version
  const {manifest,change,versions}=changes(feed,same ? old.photos : {},same ? old.channels : {})
  const input=resolve(dir,'update-'+process.pid+'.json')
  try {
    await write(input,change)
    if(await cloudOnly(dir)) return null
    await run(process.execPath,[firebase,'database:update',path,input,'--force','--project',project,'--non-interactive'],
      {cwd:dir,timeout:90000,env:{HOME:homedir(),PATH:process.env.PATH,CI:'1',FIREBASE_CLI_DISABLE_UPDATE_CHECK:'1'}})
  } finally {
    await rm(input,{force:true})
  }
  if(await remote(endpoint,'edition/updatedAt')!==feed.updatedAt) throw Error('Version mismatch')
  await write(manifestPath,{version:feed.updatedAt,photos:manifest,channels:versions})
  return Object.keys(change).filter(k=>k.startsWith('photos/') && change[k]).length
}

async function publish(dir) {
  if(await cloudOnly(dir)) {
    console.log(JSON.stringify({skipped:'cloud-only'}))
    return
  }
  const history=resolve(dir,'seen.json')
  const status=resolve(dir,'status.json')
  const last=await optional(status,{})
  const seen=new Map(Object.entries(await optional(history,{})))
  const attempt=new Date().toISOString()
  let stage='collect'
  try {
    const previous=await optional(resolve(dir,'current.json'),{})
    const feed=await collectEdition(seen,last.lastFailureAt,previous.wire)
    if(await cloudOnly(dir)) return
    const {updatedAt,stories,editionStatus:info}=feed
    await write(history,Object.fromEntries([...seen].filter(([,at])=>Date.parse(at)>Date.now()-7*86400000)))
    await write(resolve(dir,'current.json'),feed)
    stage='publish'
    const uploaded=await sync(feed,dir)
    if(uploaded===null) return
    const record={attempt,updatedAt,completedAt:new Date().toISOString(),lastFailureAt:last.lastFailureAt,
      feeds:info.feedCount,sources:info.sourceCount,stories:stories.length,wire:info.wireCount,covers:info.coverCount,uploaded}
    await write(status,record)
    console.log(JSON.stringify(record))
  } catch {
    const record={...last,lastFailureAt:new Date().toISOString(),stage}
    await write(status,record)
    console.error(JSON.stringify({attempt,stage,failed:true}))
    process.exitCode=1
  }
}

if(import.meta.main) {
  process.umask(0o077)
  await publish(process.cwd()).catch(()=>{console.error('Local publisher unavailable');process.exitCode=1})
}
