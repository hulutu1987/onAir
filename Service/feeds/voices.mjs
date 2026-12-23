// A public post is a related primary source, never a news desk, a second
// report, a quote, or a substitute for the article's reading route.
import {validTruthLink} from './truth-source.mjs'
import {validXLink,xPeople} from './x-source.mjs'

export const isVoice=row=>row?.platform==='X'||row?.platform==='Truth Social'
const archive='Trump’s Truth + CNN'
export function voiceRef(post,now=Date.now()){
  const truth=validTruthLink(post)
  if(!truth&&!validXLink(post))return null
  const {platform,handle,url,publishedAt}=post
  const age=now-Date.parse(publishedAt)
  if(!(age>=0&&age<86400000))return null
  const name=truth?'Donald J. Trump':xPeople[handle]
  return {source:name+' · '+platform,title:'View the original post by '+handle+
    (truth?' · Archives: '+archive:''),platform,handle,url,publishedAt}
}

export function validVoiceRef(ref,now=Date.now()){
  if(!isVoice(ref))return false
  const actual=voiceRef({...ref,via:ref.platform==='X'?'X oEmbed':archive},now)
  return !!actual&&Object.keys(ref).length===6&&Object.keys(actual).every(k=>ref[k]===actual[k])
}

// Apply after review and Home selection. A fresh decision is required on
// every edition, even if the two-hour Home hold keeps the same article.
export function attachVoices(items,voices,rows,now=Date.now()){
  const present=new Set(items.map(row=>row.id))
  const front=new Set(items.filter(row=>row.ranking?.home||row.englishRank).map(row=>row.id))
  const selected=new Map()
  for(const {id,ref,companions=[]} of voices){
    // A newer bulletin may change the leading desk during the two-hour
    // hold. Preserve the link on a verified Home article for the same
    // event, without duplicating the post or using a previous decision.
    const matches=[id,...companions]
    const target=matches.find(key=>front.has(key))??matches.find(key=>present.has(key))
    if(target&&!selected.has(target))selected.set(target,ref)
  }
  const current=new Map(rows.filter(row=>selected.has(row.id)).map(row=>[row.id,row]))
  let count=0
  for(const item of items){
    const ref=selected.get(item.id),row=current.get(item.id)
    if(!row||row.title!==item.title||row.source!==item.source||row.url!==item.url||
        item.platform||now-Date.parse(item.publishedAt)>12*3600000||item.review?.safety!=='passed'||item.review.sourceStatus!=='matched'||
        item.review.status==='flagged'||!validVoiceRef(ref,now))continue
    const others=item.related.filter(x=>!isVoice(x))
    if(others.length>=4){
      const i=others.findLastIndex(r=>!r.original&&r.url!==item.imageSourceURL&&
        !item.readingSources?.some(p=>p.url===r.url))
      if(i<0)continue
      others.splice(i,1)
    }
    item.related=[ref,...others]
    count++
  }
  return count
}
