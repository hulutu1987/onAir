import {validVoiceRef} from '../feeds/voices.mjs'
import {pageCitations} from './coverage.mjs'
import {xLink} from '../feeds/x-source.mjs'
import {sourceOf,unsafeText,portableRisk} from '../safety/portable.mjs'

// The RPC accepts screened public news metadata only. No account, device address,
// reading history, reader location or user-entered query leaves the reader.
export async function trendScores(rows,env,now=Date.now(),timeout=15000,checks,bulletins=[]) {
  const items=[],ids=new Set()
  for(const row of rows) {
    if(row.kind || row.author || row.submittedBy || row.forwardedBy || row.linkShared || row.originalID ||
        ids.has(row.id) || !(row.date<=now && now-row.date<21600000) ||
        sourceOf(row)!=='matched' || !row.title || unsafeText(row.title))continue
    const {id,date,title,source,region,platform,topic,socialActions}=row
    const summary=typeof row.summary==='string'?row.summary.slice(0,210):''
    if(unsafeText(summary)||portableRisk([title,summary]))continue
    const cited=Array.isArray(row.figureLinks)?row.figureLinks.slice(0,8).map(xLink).filter(Boolean):[]
    const links=platform||row.imageRestricted?[]:[...new Set([...cited,...pageCitations(row,checks,now)])]
    items.push({id,date,title,source,region,platform,topic,socialActions,summary,
      ...(links.length&&{figureLinks:links})})
    ids.add(id)
  }
  // Same-cycle reviewed English wire holds earlier reports across RSS
  // rotations. Only newsroom headlines, never a previous social selection.
  const history=[],archived=new Set()
  for(const row of bulletins){
    const date=Date.parse(row.publishedAt)
    if(row.voice||row.platform||row.kind||row.author||row.submittedBy||row.forwardedBy||row.originalID||
        row.linkShared||ids.has(row.id)||archived.has(row.id)||row.review?.safety!=='passed'||
        row.review.sourceStatus!=='matched'||sourceOf(row)!=='matched'||!(date<=now&&now-date<43200000))continue
    history.push({id:row.id,source:row.source,title:row.title,date})
    archived.add(row.id)
    if(history.length===800)break
  }
  const scores=new Map()
  let timer
  try {
    if(!items.length || !env.TRENDS)throw Error('No ranking service')
    const result=await Promise.race([env.TRENDS.rank(items,history),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Ranking deadline')),timeout)
    })])
    const {rankings,summary}=result
    if(!Array.isArray(rankings) || !rankings.length || rankings.length>items.length ||
       !(summary?.at>=now-60000 && summary.at<=Date.now()+60000))throw Error('Invalid trends')
    for(const {id,boost,readerBoost=0,searchMarkets,trendPlatforms} of rankings) {
      if(!ids.has(id)||scores.has(id)||!Number.isFinite(boost)||boost<0||boost>45||!Number.isFinite(readerBoost)||Math.abs(readerBoost)>7||
          !Number.isInteger(searchMarkets)||searchMarkets<0||searchMarkets>21||
          !Number.isInteger(trendPlatforms)||trendPlatforms<0||trendPlatforms>3)
        throw Error('Invalid ranking')
      scores.set(id,{trendBoost:boost,...(readerBoost&&{readerBoost}),searchMarkets,trendPlatforms})
    }
    const voices=[],used=new Set()
    if(Array.isArray(result.voices))for(const record of result.voices.slice(0,4)){
      if(!record||!scores.has(record.id)||used.has(record.id)||!validVoiceRef(record.ref,summary.at)||
        used.has(record.ref.url)||items.find(x=>x.id===record.id)?.platform)continue
      used.add(record.id)
      used.add(record.ref.url)
      const companions=Array.isArray(record.companions)?record.companions.slice(0,4).filter(id=>archived.has(id)):[]
      voices.push({id:record.id,ref:record.ref,...(companions.length&&{companions})})
    }
    return {scores,voices,summary:{mode:'live',...summary}}
  } catch {
    // Keep verified media and source diversity even during a regional outage.
    return {scores:new Map(),voices:[],summary:{at:now,mode:'media-only',candidates:items.length}}
  } finally {clearTimeout(timer)}
}
