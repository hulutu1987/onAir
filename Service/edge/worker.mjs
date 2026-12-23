import {DurableObject} from 'cloudflare:workers'
import {probe} from './probe.mjs'
import {run} from './publisher.mjs'
import {fetchBatch,partitionedRequest} from './shards.mjs'

import compiledWebp from './webp_dec.wasm'
import {installWebP} from './webp.mjs'

// Workers require a precompiled module. Only instantiate it on a WebP hit.
installWebP(compiledWebp)

const placements={primary:'enam',standby:'weur'}
// Old schedules may still fire during propagation. The lease and freshness
// checks prevent overlapping ticks from publishing twice.
const cronRoles=new Map([['*/2 * * * *','primary'],['1-59/2 * * * *','standby'],['*/5 * * * *','primary'],['2-59/5 * * * *','standby']])
function location(role) {
  if(!Object.hasOwn(placements,role)) throw Error('Unknown publishing role')
  return {locationHint:placements[role]}
}

export class Fetcher extends DurableObject {
  async batch(rows) { return fetchBatch(rows) }
  async checkPages(pages) {
    if(!Array.isArray(pages)||!pages.length||pages.length>3)throw Error('Invalid page group')
    const results=[]
    for(const page of pages) results.push(await probe(page))
    return results
  }
}

export class Publisher extends DurableObject {
  async tick(role) {
    location(role)
    await this.ctx.storage.put('schedulerRole',role)
    return this.publish(role,'cron')
  }

  async alarm() {
    const role=await this.ctx.storage.get('schedulerRole')
    if(role) await this.publish(role,'alarm')
  }

  async publish(role,trigger) {
    if(this.busy) return
    this.busy=true
    try {
      // A new cron resets the alarm. If that cron is missed, keep the same
      // two-minute rhythm until normal scheduling takes over again.
      await this.ctx.storage.setAlarm(Date.now()+(trigger==='cron'?155_000:120_000))
      const namespace=this.env.FETCHERS
      const request=partitionedRequest((rows,n)=>{
        const key=role+'-'+n%4
        return namespace.get(namespace.idFromName(key),location(role)).batch(rows)
      })
      const check=(pages,n)=>namespace.get(namespace.idFromName(role+'-'+n),location(role)).checkPages(pages)
      const result=await run({env:this.env,role,request,check,storage:this.ctx.storage,trigger})
      // Never roll back an already published edition if alert delivery is slow.
      // A standby tick can repeat the same timestamp safely.
      if(result?.updatedAt&&['published','fresh','waiting'].includes(result.status)&&this.env.ALERTS){
        try{
          const accepted=await this.env.ALERTS.published(result.updatedAt,result.publication)
          if(!accepted)console.warn('newsman edition notification deferred')
        }catch{console.warn('newsman edition notification unavailable')}
      }
      // Fan-out is downstream of the Firebase commit and notification.
      // A standby observation repairs missing regions without re-publishing.
      if(result?.updatedAt&&['published','fresh','waiting'].includes(result.status)&&this.env.DISTRIBUTION){
        try{
          const count=await this.env.DISTRIBUTION.sync(result.updatedAt,result.publication,result.newPhotos)
          if(count<6)console.warn('onAir replicas ready',count)
        }catch{console.warn('onAir replication deferred')}
      }
      console.log('newsman',role,trigger,'complete')
    } catch (error) {
      const stage=/^(?:Edge publisher failed at [a-z]+|Unexpected database|Invalid schedule)$/.test(error?.message)
        ? error.message : error instanceof SyntaxError?'invalid binding':'unavailable'
      console.error('newsman',role,trigger,'failed',stage)
      throw Error('News publication failed')
    } finally {this.busy=false}
  }
}

export default {
  async scheduled(event,env) {
    const roles=[cronRoles.get(event.cron)]
    if(!roles[0]) throw Error('Unknown schedule')
    const namespace=env.PUBLISHERS
    const results=await Promise.allSettled(roles.map(async role=>{
      await namespace.get(namespace.idFromName(role),location(role)).tick(role)
    }))
    if(results.some(r=>r.status==='rejected')) throw Error('News schedule unavailable')
  },
  fetch() { return new Response('Not found',{status:404}) }
}
