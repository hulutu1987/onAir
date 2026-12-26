import {sources} from './sources.mjs'
import {articleID} from './parse.mjs'
import {publicationTime} from './publication.mjs'
import {reviewEdition} from '../safety.mjs'
import {prioritizeWire} from './priority.mjs'
import {topicSlugs} from '../topics.mjs'
import {safePage} from './reading.mjs'
import {validVoiceRef} from './voices.mjs'

export {prioritizeWire}

const day=86_400_000
const budget=1_300_000
const cost=row=>Buffer.byteLength(JSON.stringify(JSON.stringify(row)))+1
const newest=(a,b)=>publicationTime(b.publishedAt)-publicationTime(a.publishedAt)||a.id.localeCompare(b.id)
const publishers=sources.filter(p=>p.scope!=='reading'&&p.language==='en' && !p.platform)
const headline=text=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const multimedia=/^(?:watch|listen|video|podcast|in pictures|photos|highlights)\s*[:|–-]|\b(?:in pictures|photo gallery|podcast)\b/i
export const inWindow=(stamp,now)=>{
  const age=now-publicationTime(stamp)
  return age>=0 && age<day
}

// Publisher feeds only. Strip every field that isn't part of a text bulletin before
// screening, including photos, full copy, ranking, and any reader-specific data.
function bulletin(row,now) {
  if(!row || row.kind || row.author || row.submittedBy || row.forwardedBy || row.originalID ||
    row.linkShared || row.platform || row.voice || row.zh || row.language && row.language!=='en') return
  const {id,publishedAt,title,summary,source,url,topic,region}=row
  if(![id,publishedAt,title,summary,source,url,topic,region].every(v=>typeof v==='string' && v.trim()) ||
    !Object.hasOwn(topicSlugs,topic) || !inWindow(publishedAt,now) || url.length>2048 || id!==articleID(url) ||
    [...title].length>180 || [...summary].length>191 || !/[A-Za-z]{3}/.test(title) ||
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]|<[^>]+>/u.test(title+' '+summary) ||
    multimedia.test(title) || headline(title)===headline(summary)) return
  const link=URL.parse(url)
  if(link?.protocol!=='https:' || link.username || link.password || link.port ||
    /\/(?:video|videos|av|podcasts?|gallery|audio|sounds)\//i.test(link.pathname) ||
    !publishers.some(p=>p.source===source &&
      (p.host===link.hostname || link.hostname.endsWith('.'+p.host)))) return
  return {id,publishedAt,title,summary,source,url,topic,region}
}

export async function screenWire(items,previous=[],now=Date.now()) {
  const merged=new Map()
  for(const row of previous??[]) {
    const item=bulletin(row,now)
    if(item) merged.set(item.id,item)
  }
  for(const row of items) {
    if(row.language!=='en') continue
    const old=merged.get(row.id)
    // An edit supersedes the earlier entry even if the new wording fails review.
    merged.delete(row.id)
    const item=bulletin(row,now)
    if(!item) continue
    if(old && publicationTime(old.publishedAt)<publicationTime(item.publishedAt)) item.publishedAt=old.publishedAt
    merged.set(item.id,item)
  }
  return reviewEdition([...merged.values()],{photos:false})
}

export function publicWire(screened,now) {
  const entries=[], seen=new Set()
  // Leave room for the regular edition and JSON escaping in the paired reader's
  // bounded Firebase response. Preserve the newest bulletins on exceptionally busy days.
  let bytes=0
  for(const row of screened.toSorted(newest)) {
    if(row.review?.safety!=='passed' || row.review.sourceStatus!=='matched') continue
    const item=bulletin(row,now)
    if(!item) continue
    const key=headline(item.title)
    if(seen.has(key) || seen.has(item.id)) continue
    // Budget the longest possible marker before scoring the retained set.
    bytes+=cost({...item,priority:'important'})
    if(bytes>budget) break
    seen.add(key)
    seen.add(item.id)
    entries.push(item)
  }
  return prioritizeWire(entries,now)
}

// Construct the entire entry from its two public references. There is no
// free-form post text. The displayed headline belongs to the reporting desk.
function voiceBulletin(media,ref,now){
  if(!media||!safePage(media)||!validVoiceRef(ref,now))return
  const {source,url,publishedAt,platform,handle}=ref
  const name=source.slice(0,-(' · '+platform).length)
  // Swift's ICU classifies the middle dot as Han punctuation. Keep it in
  // the byline only so the English text filter accepts this bulletin.
  const full=name+' on '+platform+' | '+media.source+' coverage — '+media.title
  const long=[...full].length>180
  const title=long?[...full].slice(0,179).join('').replace(/\s+\S*$/,'')+'…':full
  const summary=long?media.title:'Personal post by '+handle+'. The headline is from '+media.source+'.'
  return {id:articleID(url),publishedAt,title,summary,source,url,topic:media.topic,region:media.region,
    voice:{id:media.id,ref:{...ref}}}
}
const postKey=ref=>ref.platform+'/'+ref.url.split('/').at(-1)

// Require the public wire shape, not a raw candidate, a personalized copy
// or a publisher-supplied claim that review succeeded.
function mediaBulletin(row,now){
  const item=bulletin(row,now)
  if(!item)return
  const tagged=Object.hasOwn(row,'priority')
  if(tagged&&row.priority!=='important'&&row.priority!=='breaking')return
  if(Object.keys(row).length===Object.keys(item).length+Number(tagged))return item
}

// Add only this edition's selections after all ranking and alert decisions.
// Prior social entries never survive on their own or displace a news item.
export function addVoiceBulletins(wire,voices,now=Date.now()){
  const rows=wire.filter(row=>!row.voice&&inWindow(row.publishedAt,now))
  if(!voices?.length)return rows
  const byId=new Map(rows.map(row=>[row.id,row]))
  const titles=new Set(rows.map(row=>headline(row.title))),posts=new Set()
  let bytes=rows.reduce((n,row)=>n+cost(row),0)
  for(const choice of voices){
    const media=byId.get(choice?.id)
    if(!media||!mediaBulletin(media,now))continue
    const item=voiceBulletin(media,choice.ref,now)
    if(!item||posts.has(postKey(choice.ref))||titles.has(headline(item.title)))continue
    const size=cost(item)
    if(bytes+size>budget)continue
    bytes+=size
    byId.delete(media.id)
    titles.add(headline(item.title))
    posts.add(postKey(choice.ref))
    rows.push(item)
  }
  return rows.sort(newest)
}

// Imported editions are authenticated publisher output. Enforce the same narrow
// schema on read and never accept unsorted, expired or extra private fields.
export function validWire(rows,now) {
  if(!Array.isArray(rows)) return false
  const ids=new Set(), titles=new Set()
  const media=new Map(),posts=new Set()
  for(const row of rows){
    if(row?.voice)continue
    const item=mediaBulletin(row,now)
    if(!item)return false
    media.set(item.id,item)
  }
  let cursor=now
  for(const row of rows) {
    let item=row
    if(row.voice){
      const {id,ref}=row.voice
      item=voiceBulletin(media.get(id),ref,now)
      if(!item||Object.keys(row.voice).length!==2||posts.has(postKey(ref))||
          Object.keys(row).length!==Object.keys(item).length||
          Object.keys(item).some(k=>k!=='voice'&&row[k]!==item[k]))return false
      posts.add(postKey(ref))
      media.delete(id)
    }
    const key=headline(item.title), stamp=publicationTime(item.publishedAt)
    if(ids.has(item.id) || titles.has(key) || stamp>cursor) return false
    ids.add(item.id)
    titles.add(key)
    cursor=stamp
  }
  return true
}
