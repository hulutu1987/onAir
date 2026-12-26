import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {readingReports} from './event-match.mjs'
import {screenPublisherText} from '../safety/portable.mjs'
import {primaryPage,reference,validReadingSources} from '../feeds/reading.mjs'
import {validText} from '../feeds/text.mjs'
import {xLink} from '../feeds/x-source.mjs'
import {permittedPhoto} from './photos.mjs'

const minute=60000
const key=page=>createHash('sha256').update(JSON.stringify([2,page.source,page.url,page.title])).digest('hex')
const digest=row=>JSON.stringify([row.source,row.url,row.title,row.publishedAt,row.summary])
// Only the four public reference fields survive a fast RSS rotation. The
// digest binds them to one edition of a story and cannot hold a user draft.
const routeKey=row=>createHash('sha256').update(digest(row)).digest('hex')
export function retainedRoutes(stories){
  const routes={}
  let remaining=96000
  for(const story of stories){
    if(!Array.isArray(story.readingSources)||!story.readingSources.length||!primaryPage(story))continue
    const refs=story.readingSources.slice(0,2).map(reference)
    const bytes=Buffer.byteLength(JSON.stringify(refs))+70
    if(bytes>remaining)continue
    remaining-=bytes
    routes[routeKey(story)]=refs
  }
  return routes
}
const lead=row=>row.ranking?.home||row.englishRank
const direct=row=>!row.platform||row.platform==='Sina'

// Give a few timely, corroborated events an early page check. This only
// reallocates the existing probe and photo queues. Final selection still
// requires a readable article, a reviewed cover and normal event diversity.
export function trendCandidates(stories,now) {
  const strength = row => {
    const {searchMarkets=0,trendPlatforms=0,recentSources=1,trendBoost=0}=row.ranking??{}
    const age=now-Date.parse(row.publishedAt)
    if(!(age>=0 && age<120*minute && trendBoost>0) || row.review?.safety!=='passed' ||
        row.review.sourceStatus!=='matched'||row.review.status==='flagged'||
        row.correction?.verdict==='no'||row.imageRestricted)return 0
    const signals=searchMarkets+trendPlatforms
    if(!signals || signals===1 && recentSources<2)return 0
    return (Math.min(3,signals)+Math.min(45,trendBoost)/45)*2**(-age/(60*minute))
  }
  const outlets=new Set()
  return stories.map(row=>({row,score:strength(row)})).filter(s=>s.score>0)
    .sort((a,b)=>b.score-a.score).map(x=>x.row).filter(row=>{
      if(outlets.has(row.source))return false
      outlets.add(row.source)
      return true
    })
}

function citations(ok,values){
  const links=ok&&Array.isArray(values)?values.slice(0,8).map(xLink).filter(Boolean):[]
  return links.length?{figureLinks:links}:{}
}

export function pageCitations(row,checks,now){
  const saved=checks?.[key(row)]
  if(!saved?.ok||saved.at>now||!(now-saved.at<25*minute))return []
  return citations(true,saved.figureLinks).figureLinks??[]
}

// Rank first, then test the held slots, same-event routes and the highest
// ranked illustrated reserves. Check only metadata from the screened inputs.
// The cache is private, bounded, and tied to the exact URL, title and outlet.
export async function planReading({stories,candidates,bulletins=[],previous,check,now=Date.now(),holdMs}) {
  const current=new Map(candidates.map(r=>[r.id,r]))
  const seenURLs=new Set(candidates.map(c=>c.url))
  const held=previous?.rows??[]
  const due=!held.length||now-Date.parse(previous.since)>=holdMs
  const pool=screenPublisherText(candidates.filter(c=>direct(c)&&c.date<=now&&now-c.date<1440*minute&&
    !c.owner&&!c.userID&&(!c.review||primaryPage(c))))
  // A publisher may rotate its RSS feed before the next coverage check. Reuse
  // only the reviewed newsrooms from this edition's 24h wire, never a social
  // post or a URL supplied by a reader. Even a rejected RSS edit supersedes
  // any earlier bulletin. Only the four public reference fields can survive.
  const archive=bulletins.filter(b=>b&&!b.voice&&!b.platform&&!b.owner&&!b.userID&&
    !current.has(b.id)&&!seenURLs.has(b.url)&&primaryPage(b)&&
    Date.parse(b.publishedAt)<=now&&now-Date.parse(b.publishedAt)<24*60*minute)
  pool.push(...screenPublisherText(archive))
  for(const b of bulletins)if(b?.url)seenURLs.add(b.url)
  const prior=previous?.checks??{}
  const cache=new Map(),plans=new Map()
  const stats={examined:0,passed:0,cached:0}
  function include(page){
    const k=key(page)
    if(cache.has(k))return k
    const saved=prior[k]
    if(saved&&typeof saved.ok==='boolean'&&saved.at<=now&&now-saved.at<(saved.ok?25:12)*minute){
      cache.set(k,{at:saved.at,ok:saved.ok,...citations(saved.ok,saved.figureLinks)})
      stats.cached++
    }
    return k
  }
  function plan(row) {
    const id=digest(row)
    if(plans.has(id))return plans.get(id)
    const main=primaryPage(row)
    if(!main)return
    const fresh=current.get(row.id)
    // A different story at the same URL invalidates the entire previous
    // plan, including prior alternatives. Devices always try this URL first.
    if(fresh&&(fresh.source!==row.source||fresh.title!==row.title||fresh.url!==row.url))return
    const licensed=!!(fresh?.fullText&&fresh.title===row.title&&fresh.source===row.source&&
      fresh.url===row.url&&validText(fresh.fullText,row))
    const alt=[]
    const found=readingReports(row,pool).map(reference)
    // A confirmed report can leave a rolling RSS feed during the hold.
    // A new version or an explicit rejection always overrides the old one.
    const last=previous?.routes?.[routeKey(row)]
    const allowed=Array.isArray(last)?last.slice(0,2):[]
    for(const ref of [...row.readingSources??[],...allowed]){
      if(ref&&now-Date.parse(ref.publishedAt)<1440*minute&&!seenURLs.has(ref.url))found.push(ref)
    }
    for(const item of found) {
      if(alt.some(p=>p.source===item.source)||!validReadingSources({...row,readingSources:[item]},now))continue
      alt.push(item)
      // If the closest two publishers are restricted, another independently
      // matched report can still work. Never publish more than two links.
      if(alt.length===4)break
    }
    const p={main,licensed,alt}
    plans.set(id,p)
    for(const page of [main,...alt])include(page)
    return p
  }
  const served=page=>cache.get(key(page))?.ok===true
  const ready=row=>{
    const p=plan(row)
    return !!(p&&(p.licensed||served(p.main)||p.alt.some(served)))
  }
  const queued=new Set()
  const start=Date.now()
  async function scan(pages,max){
    const queue=[]
    for(const page of pages){
      if(!page||queue.length>=max)continue
      const k=key(page)
      if(queued.has(k)||cache.has(k))continue
      queued.add(k)
      queue.push(page)
    }
    // Four fetchers. One page at a time per object bounds peak DOM memory.
    // The caller receives counts only. RPC errors are not cached as a denial.
    let index=0
    async function next(shard){
      while(index<queue.length&&Date.now()-start<33000) {
        const batch=queue.slice(index,index+3)
        index+=batch.length
        stats.examined+=batch.length
        let results
        try {results=await check(batch.map(({source,url,title})=>({source,url,title})),shard)}catch{continue}
        if(!Array.isArray(results)||results.length!==batch.length)continue
        for(let i=0;i<batch.length;i++) {
          const result=results[i]
          const ok=Number.isInteger(result?.paragraphs)&&result.paragraphs>=3&&
            Number.isInteger(result.characters)&&result.characters>=220
          if(ok)stats.passed++
          cache.set(key(batch[i]),{at:now,ok,...citations(ok,result?.figureLinks)})
        }
      }
    }
    await Promise.all([0,1,2,3].map(next))
  }
  const pages=row=>{
    const p=plan(row)
    return !p?[]:p.licensed?p.alt:[p.main,...p.alt]
  }
  const active=[...held.map(plan).filter(p=>p&&!p.licensed).map(p=>p.main),...held.flatMap(r=>plan(r)?.alt??[])]
  // A quiet cycle may need some of the previous illustrated reports to
  // finish the new board. Always recheck their reading routes, even when
  // many new candidates would otherwise consume the entire probe budget.
  await scan(active,48)
  const rotation=due||held.some(row=>!ready(row))
  const warm=rotation||now-Date.parse(previous.since)>=holdMs-20*minute
  // Avoid spending the entire picture or network allowance on a single feed.
  const priority=stories.filter(s=>Date.parse(s.publishedAt)<=now&&now-Date.parse(s.publishedAt)<21*3600000)
  const extras=priority.filter(s=>!lead(s)&&permittedPhoto(s))
  const counts=new Map()
  const wave=extras.filter(s=>{
    const count=(counts.get(s.source)??0)+1
    counts.set(s.source,count)
    return count<=3
  })
  // Give every event a first chance before testing the next publisher for
  // the same story. A cached denial must not consume another slot.
  const alternatives=stories.map(plan).filter(p=>p&&!p.licensed&&p.alt.length)
  const alternates=[0,1,2,3].flatMap(i=>alternatives.map(p=>p.alt[i]).filter(Boolean))
  const fronts=priority.filter(lead).flatMap(pages)
  const chances=[...wave,...extras,...priority].flatMap(pages)
  // Preserve the chart budget. During a hold, spend at most four additional
  // three-page batches on untested alternate routes, never on filler traffic.
  const limit=rotation?48:warm?9:4
  const trending=trendCandidates(priority,now).slice(0,3).flatMap(pages)
  const order=rotation?[...fronts,...trending,...chances.slice(0,16),...alternates.slice(0,6),...chances,...alternates]:
    [...trending.slice(0,warm?4:2),...alternates,...fronts,...chances]
  await scan(order,Math.max(0,limit-stats.examined))
  // An expiring board can consume a whole quiet cycle. Still use spare
  // capacity for alternate reports, within the same hard 48-page ceiling.
  if(!rotation)await scan(alternates,Math.min(12,Math.max(0,48-stats.examined)))
  function attach(row){
    delete row.readingSources
    const p=plans.get(digest(row))
    const refs=p?.alt.filter(served).slice(0,2)
    if(refs?.length)row.readingSources=refs
  }
  for(const row of [...held,...stories])attach(row)
  const checks=Object.fromEntries(cache)
  // Recheck what survived the final export, including the byte limit and
  // exact credit fields. A route dropped in serialization must not qualify.
  function exported(row){
    const p=plans.get(digest(row))
    return !!(p&&(row.fullText&&p.licensed&&validText(row.fullText,row)||served(p.main)||
      row.readingSources?.some(r=>p.alt.some(a=>a.url===r.url&&a.source===r.source&&served(r)))))
  }
  return {ready,checks,stats,exported}
}
