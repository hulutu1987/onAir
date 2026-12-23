import {DurableObject,WorkerEntrypoint} from 'cloudflare:workers'
import {gzipSync,gunzipSync} from 'node:zlib'
import {discovery,sampleVoices,retrySample} from './voices.mjs'
import {DurableDatabase} from '../community/sqlite.mjs'
import {acceptRatings,recentRatings} from './ratings.mjs'
import {analyze} from './engine.mjs'
import {refreshBoards} from './sources.mjs'

const pack=x=>gzipSync(JSON.stringify(x))
function unpack(raw){
  if(!raw)return {}
  return JSON.parse(gunzipSync(raw,{maxOutputLength:1500000}).toString('utf8'))
}

export class Observatory extends DurableObject {
  ratings(batch){
    const db=new DurableDatabase(this.ctx.storage)
    return db.atomic(()=>acceptRatings(db,batch))
  }
  async refresh(){
    if(this.pending)return this.pending
    this.pending=this.loadBoards()
    try{return await this.pending}finally{this.pending=null}
  }
  async loadBoards() {
    const store=this.ctx.storage
    const prior=await store.get(['boards','citations'])
    const before=unpack(prior.get('boards')),now=Date.now()
    const recent=before.at>now-12*60000&&Object.keys(before.data??{}).length
    const early=recent&&now-before.at<9*60000&&retrySample(before.sample,now)
    const upgrade=recent&&before.sample?.stats?.truthRSS===undefined
    if(early||upgrade){
      const sample=await sampleVoices(prior.get('citations'),now)
      if(early)sample.stats.rechecked=true
      const result={...before,sample}
      await store.put('boards',pack(result))
      return result
    }
    if(before.sample&&before.at>now-4*60000 && recent)return before
    const errors={}
    const [data,sample]=await Promise.all([refreshBoards(before.data,now,fetch,errors),
      sampleVoices(prior.get('citations'),now).catch(()=>({at:now,posts:[],stats:{unavailable:true}}))])
    const result={at:now,data,errors,sample}
    const bytes=pack(result)
    await store.put('boards',bytes)
    console.log('newsman boards refreshed',Object.keys(data).length,bytes.length,JSON.stringify(errors))
    return result
  }
  async rank(items,history=[]) {
    if(!Array.isArray(items)||items.length>2400||!Array.isArray(history)||history.length>800)throw Error('Invalid candidate list')
    const store=this.ctx.storage
    const values=await store.get(['boards','model'])
    let boards=unpack(values.get('boards'))
    const model=unpack(values.get('model'))
    // A new installation may receive a publication before the first Cron.
    // Await a cold fetch. A missed Cron subsequently uses the same recovery.
    if(!boards.sample || !boards.at || boards.at<Date.now()-12*60000 || !Object.keys(boards.data??{}).length)boards=await this.refresh()
    else if(boards.sample.stats?.truthRSS===undefined||retrySample(boards.sample,Date.now())){
      try{boards=await this.refresh()}catch{}
    }
    const now=Date.now(),feedback=recentRatings(new DurableDatabase(store),now)
    const result=analyze(items,boards.data??{},model,now,boards.sample,history,feedback)
    result.summary.ratedStories=feedback.length
    result.summary.boardCheck=boards.at
    result.summary.errors=boards.errors??{}
    const slot=Math.floor(now/600000)%144
    await store.put({citations:discovery(items,now),model:pack(model),['sample-'+slot]:pack(result.summary)})
    return result
  }
}

function station(env) {
  return env.OBSERVATORY.get(env.OBSERVATORY.idFromName('world-v1'),{locationHint:'enam'})
}

// The ranking service has no public endpoint, account tokens or Firebase key.
export class Ranking extends WorkerEntrypoint {
  async ratings(batch){return station(this.env).ratings(batch)}
  async rank(items,history=[]) {return station(this.env).rank(items,history)}
}
export default {
  async scheduled(event,env){await station(env).refresh()},
  fetch(){return new Response('Not found',{status:404})}
}
