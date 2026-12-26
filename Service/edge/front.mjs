import {attributedCover,dropCover} from '../feeds/covers.mjs'
import {isVoice} from '../feeds/voices.mjs'
import {articleID} from '../feeds/parse.mjs'
import {picturedLeads,replaceLeads} from '../feeds/rank.mjs'
import {deniesImages} from '../feeds/publisher-images.mjs'
import {sample,screenPublisherText} from '../safety/portable.mjs'
import {retainedRoutes,trendCandidates} from './coverage.mjs'
import {sameEventReports} from './event-match.mjs'

export const holdMs=2*3600_000
const day=24*3600_000
const lead=row=>!!(row.englishRank || row.ranking?.home)

// Only public, previously screened articles go into the private hold. The
// rest of the news, wire and publication clock are independent of this list.
export function snapshot(feed) {
  const since=feed.editionStatus.homeSince
  if(!since)return
  const routes=retainedRoutes(feed.stories)
  return {since,...(Object.keys(routes).length&&{routes}),rows:feed.stories.filter(lead).map(row=>({
    ...row,...(row.related&&{related:row.related.filter(ref=>!isVoice(ref))})
  })),...(feed.readingChecks&&{checks:feed.readingChecks})}
}

export function completeFront(rows) {
  if(!Array.isArray(rows) || rows.length<10 || rows.length>20 ||
     rows.filter(row=>row.ranking?.home).length!==10 ||
     rows.filter(row=>row.englishRank).map(row=>row.englishRank).sort((a,b)=>a-b).join(',')!=='1,2,3,4,5,6,7,8,9,10')return false
  return new Set(rows.map(row=>row.id)).size===rows.length &&
    new Set(rows.map(row=>row.imageURL)).size===rows.length &&
    rows.every(row=>lead(row) && row.id===articleID(row.url) && row.review?.safety==='passed' &&
      row.review.sourceStatus==='matched' && /^\/media\/safe-[a-f0-9]{64}$/.test(row.imageURL) &&
      !deniesImages(row.imageCredit) && attributedCover(row))
}

function usable(previous,photos,raw,now) {
  return completeFront(previous?.rows) && reusable(previous,photos,raw,now)
}

function reusable(previous,photos,raw,now) {
  const rows=previous.rows
  if(!(Date.parse(previous.since)<=now) ||
     !rows.every(row=>photos.approved(row) && Date.parse(row.publishedAt)<=now &&
       now-Date.parse(row.publishedAt)<day) ||
     screenPublisherText(rows).length!==rows.length)return false
  const used=new Set(rows.map(row=>row.imageSourceURL))
  const urls=new Set([...used,...rows.map(row=>row.url)])
  const current=raw.filter(row=>urls.has(row.url))
  if(current.some(row=>used.has(row.url) && (row.imageRestricted || deniesImages(row.imageCredit))))return false
  const checked=screenPublisherText(current)
  if(checked.length!==current.length)return false
  for(const row of rows.filter(s=>s.imagePublisher)) {
    const article=checked.find(c=>c.url===row.imageSourceURL)
    if(article && !sameEventReports(row,[article]).length)return false
  }
  return true
}

function unrank(row) {
  const {englishRank,...other}=row
  return {...other,ranking:{...row.ranking,home:false}}
}

function combine(front,stories) {
  const ids=new Set(front.map(row=>row.id))
  const rest=stories.filter(row=>!ids.has(row.id)).map(unrank)
  // Never expose the same photo in an unrelated channel, including a donor
  // article still present in the interests pool.
  const used=new Set(front.map(row=>row.imageURL))
  for(const row of rest)if(used.has(row.imageURL))dropCover(row)
  // Held leaders can displace the oldest items in the topic pool. Preserve
  // the publisher-diverse video reserve without changing either top ten.
  const clips=new Set(),keep=new Set()
  for(const item of rest){
    if(clips.size===8)break
    if(item.video && !clips.has(item.video.url)){
      clips.add(item.video.url)
      keep.add(item)
    }
  }
  for(const item of rest){
    if(front.length+keep.size>=160)break
    keep.add(item)
  }
  return [...front,...rest.filter(item=>keep.has(item))]
}

// Retain the exact report URL even when the attachment came from a
// domain-verified social account. Its credits are separate from the byline.
function credit(target,donor) {
  if(!donor?.imageURL || !attributedCover(donor) || donor.imageRestricted ||
      donor.imageSourceURL!==donor.url || donor.source===target.source)return false
  const {title,source,url,publishedAt,platform,handle,imageURL,imageCredit}=donor
  const reference={title,source,url,publishedAt,...(platform && {platform}),...(handle && {handle})}
  const existing=target.related.filter(ref=>ref.url!==url)
  if(existing.length>=4)return false
  const next={...target,related:[...existing,reference],imagePublisher:source,imageSourceURL:url,imageURL,imageCredit}
  if(!attributedCover(next) || !sample(next,true))return false
  Object.assign(target,next)
  dropCover(donor)
  return true
}

async function illustrate(stories,candidates,photos,env,now,ready) {
  const primary=stories.filter(row=>lead(row)&&ready(row))
  const options=[...primary,...stories.filter(s=>!lead(s)&&ready(s)).slice(0,24)]
  const restricted=new Set(candidates.filter(c=>c.imageRestricted || deniesImages(c.imageCredit)).map(c=>c.url))
  for(const row of stories)if(restricted.has(row.url))row.imageRestricted=true
  const pool=screenPublisherText(candidates.filter(c=>!restricted.has(c.url) && c.date<=now && now-c.date<day))
  const byID=new Map(stories.map(row=>[row.id,row]))
  const important=new Set(), matches=new Map(), eventLinks=new Map()
  // Clustering can absorb the best picture source into a text-only lead.
  // Look at raw, screened reports too, not just the visible 160 headlines.
  for(const row of options) {
    const others=[]
    const reports=sameEventReports(row,pool)
    if(reports.length)eventLinks.set(row.id,reports.map(c=>c.url))
    for(const candidate of reports) {
      const donor=byID.get(candidate.id)??candidate
      if(lead(donor) || donor.imageRestricted || (important.size>=12 && !important.has(donor.id)))continue
      // Recheck the actual edition record when two feeds syndicate
      // different revisions at the same canonical URL.
      if(donor!==candidate && !sameEventReports(row,[donor]).length)continue
      if(!lead(row) && stories.includes(donor) && stories.indexOf(donor)<stories.indexOf(row))continue
      byID.set(donor.id,donor)
      others.push(donor)
      important.add(donor.id)
      if(others.length>=2)break
    }
    matches.set(row,others)
  }
  // Include replacement candidates during a rotation, even after the small
  // background budget runs out. The global moderation ceiling still applies.
  for(const row of stories.filter(s=>!lead(s) && ready(s) && !s.imageRestricted && s.imageURL).slice(0,16))important.add(row.id)
  for(const row of options.filter(s=>!s.imageURL&&!s.imageRestricted).slice(0,6))important.add(row.id)
  // The initial ranking predates the page checks. A rejected lead would
  // otherwise jump back to the front of the download queue via byID.
  const priority=[...new Set([...primary,...[...matches.values()].flat(),...options,...byID.values()])].filter(row=>{
    if(!lead(row)||ready(row))return true
    dropCover(row)
    delete row.imageAlternatives
    return false
  })
  await photos.attach(priority,env,undefined,undefined,important)
  for(const row of options) {
    if(row.imageURL)continue
    for(const donor of matches.get(row))if(credit(row,donor))break
  }
  return eventLinks
}

// Lock both selections to the actual publication time, never to even hours
// on a wall clock. A late job cannot shorten the next edition's two hours.
export async function prepareHome({stories,candidates,photos,env,previous,now=Date.now(),reading}) {
  const ready=reading?.ready??(()=>true)
  const available=usable(previous,photos,candidates,now)
  const elapsed=now-Date.parse(previous?.since)
  // A replacement can be newer than the original board. Keep the original
  // clock and repair revoked slots individually without rotating the rest.
  if(elapsed>=0 && elapsed<holdMs && completeFront(previous?.rows)) {
    const conflicts=photos.conflicts(previous.rows)
    for(const row of previous.rows)if(!ready(row) ||
      (!available && !reusable({since:previous.since,rows:[row]},photos,candidates,now)))conflicts.add(row.id)
    photos.pin(previous.rows.filter(row=>!conflicts.has(row.id)))
    const merged=combine(previous.rows,stories)
    // Keep candidate covers warm at a bounded rate before the next rotation.
    const other=merged.slice(previous.rows.length)
    const warm=new Set()
    if(conflicts.size || Date.parse(previous.since)+holdMs-now<=20*60_000){
      // A trend may have a readable article but no RSS image. Try its
      // publisher metadata within the same three-slot prefetch budget.
      for(const row of trendCandidates(other.filter(ready),now).slice(0,2))warm.add(row.id)
      for(const row of other) {
        if(warm.size===3)break
        if(row.imageURL && !row.imageRestricted && ready(row))warm.add(row.id)
      }
    }
    if(reading&&conflicts.size){
      // Keep each unaffected slot and its photo. Use the same reviewed photo
      // acquisition and donor checks as a normal rotation for replacements.
      await illustrate(other,candidates,photos,env,now,ready)
    }else await photos.attach(other,env,undefined,undefined,warm)
    if(conflicts.size) {
      const repaired=replaceLeads(previous.rows,conflicts,other.filter(ready),now)
      if(!completeFront(repaired) || photos.conflicts(repaired).size)throw Error('No verified replacement for a missing front-page route or cover')
      // Keep current, screened items in the topic list after a repair. Do
      // not reintroduce a previous cover or unmoderated image from the feed.
      const displaced=stories.filter(row=>conflicts.has(row.id)).map(row=>{
        const item=unrank(row)
        dropCover(item)
        return item
      })
      return {items:combine(repaired,[...displaced,...other]),since:previous.since}
    }
    return {since:previous.since,items:merged}
  }
  const eventLinks=await illustrate(stories,candidates,photos,env,now,ready)
  const next=picturedLeads(stories.filter(ready),now,eventLinks)
  if(completeFront(next) && next.some(row=>row.ranking.home && now-Date.parse(row.publishedAt)<holdMs))
    return {items:combine(next,stories)}
  // Reuse individual still-current articles when the fresh set alone has
  // fewer than ten. A changed headline, revoked credit, missing picture,
  // duplicate event or unavailable text still excludes that specific row.
  if(reading && completeFront(previous?.rows)){
    const eligible=stories.filter(row=>ready(row)&&row.imageURL)
    const ids=new Set(eligible.map(row=>row.id))
    const reserve=[]
    for(const row of previous.rows){
      if(ids.has(row.id)||!ready(row)||!reusable({since:previous.since,rows:[row]},photos,candidates,now))continue
      if(photos.conflicts([...eligible,...reserve,row]).has(row.id))continue
      reserve.push(unrank(row))
    }
    const mixed=picturedLeads([...eligible,...reserve],now,eventLinks)
    if(completeFront(mixed)&&!photos.conflicts(mixed).size&&
        mixed.some(row=>row.ranking.home&&now-Date.parse(row.publishedAt)<holdMs)){
      photos.pin(mixed)
      return {items:combine(mixed,stories)}
    }
  }
  if(available && previous.rows.every(ready) && previous.rows.every(photos.approved) && !photos.conflicts(previous.rows).size) {
    photos.pin(previous.rows)
    return {since:previous.since,items:combine(previous.rows,stories)}
  }
  throw Error('No complete reviewed front page')
}
