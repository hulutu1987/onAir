import {firebaseTarget} from '../firebase-target.mjs'
import {storeEdition,publicNews} from './release.mjs'
import {createHash} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {validPublishedEdition} from '../published.mjs'
import {uniqueCovers} from '../feeds/covers.mjs'
import {check} from '../fields.mjs'

async function get(env,key,max) {
  const base=env.NEWSMAN_ENDPOINT
  if(!firebaseTarget(base))throw Error('Missing edition binding')
  const res=await fetch(base+'/'+key+'.json',{redirect:'manual',signal:AbortSignal.timeout(8000)})
  if(!res.ok||Number(res.headers.get('content-length'))>max){await res.body?.cancel();throw Error('Unavailable edition')}
  const raw=await res.text()
  if(raw.length>max)throw Error('Invalid edition')
  return JSON.parse(raw)
}
export async function refreshEdition(env,store,candidate) {
  const storeRelease=storeEdition(env)
  const reproject=storeRelease&&store.edition.editionStatus?.publicRules!==3
  if(!reproject&&store.updatedAt && await get(env,'edition/updatedAt',100)===store.updatedAt)return false
  // The collector may forward the committed edition privately. Check the
  // exact payload against Firebase, even for an authenticated RPC. Fall back
  // to a full read on a missed callback, older producer or racing publish.
  const matches = candidate && typeof candidate.payload==='string' && candidate.payload.length<=2_500_000 &&
    createHash('sha256').update(candidate.payload).digest('hex')===await get(env,'edition/digest',100)
  const edition=matches?candidate:await get(env,'edition',3_000_000)
  const feed=JSON.parse(edition.payload)
  const {updatedAt,stories,wire,editionStatus:s}=feed
  if(updatedAt!==edition.updatedAt || !(Date.parse(updatedAt)<=Date.now()+30000) ||
      !validPublishedEdition(feed))throw Error('Invalid edition')
  if(store.updatedAt&&(updatedAt<store.updatedAt||!reproject&&updatedAt===store.updatedAt))return false
  uniqueCovers(stories)
  s.coverCount=stories.filter(story=>story.imageURL).length
  if(storeRelease){
    const previous={homeSince:store.edition.editionStatus?.homeSince,listings:store.listings}
    const release=publicNews(stories,s.homeSince,previous,Date.parse(updatedAt))
    store.importNews(release,updatedAt,{...s,publicRules:3},wire)
  }else store.importNews(stories,updatedAt,s,wire)
  return true
}
export async function approvedCover(env,id) {
  check(/^safe-[a-f0-9]{64}$/.test(id),'Image unavailable.',404)
  const jpeg=Buffer.from(await get(env,'photos/'+id,6_000_000),'base64')
  check('safe-'+createHash('sha256').update(jpeg).digest('hex')===id,'Image unavailable.',404)
  return jpeg
}
