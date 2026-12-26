import {planReading} from './coverage.mjs'
import {prepareHome,holdMs,completeFront} from './front.mjs'
import {collectNews} from '../feeds/index.mjs'
import {validPublishedEdition} from '../published.mjs'
import {formatEdition} from '../edition.mjs'
import {attachVoices} from '../feeds/voices.mjs'
import {screenWire,addVoiceBulletins} from '../feeds/wire.mjs'
import {sources} from '../feeds/sources.mjs'
import {reviewEdition} from '../safety.mjs'
import {reviewEdition as hostedReview,withReviewed} from './safety.mjs'
import {trendScores} from './trends.mjs'

const links=new Set(sources.map(source=>source.feed))
for(const actor of ['reuters.com','apnews.com','theguardian.com']) {
  links.add('https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor='+actor+'&limit=8&filter=posts_no_replies')
}

// A fetching shard has no business accepting arbitrary URLs or redirects, even
// when an otherwise authentic publisher embeds those URLs in a feed.
export function isAllowedRequest(input,init={}) {
  const href=typeof input==='string' ? input : input instanceof URL ? input.href : input?.url
  const method=init.method??input?.method??'GET'
  if(typeof href!=='string' || href.length>4096 || /[\s\\\x00-\x1f\x7f]/.test(href) || init.body) return false
  if(method==='HEAD') return (!init.redirect || init.redirect==='manual') &&
    /^https:\/\/(?:reut\.rs|bit\.ly)\/[A-Za-z0-9]{4,18}$/.test(href)
  if(method!=='GET' || (init.redirect && init.redirect!=='error')) return false
  if(links.has(href) ||
      /^https:\/\/news\.sina\.com\.cn\/[a-z]+\/\d{4}-\d\d-\d\d\/doc-[a-z0-9]+\.shtml$/i.test(href)) return true
  return false
}

export async function collect({seen=new Map(),previousWire=[],previousHome,photos,env,check,onReadingFailure,request=fetch}={}) {
  if(reviewEdition!==hostedReview) throw Error('Bundle the edge collector with edgePlugin() before running')
  const checkedRequest=(input,init={})=>{
    if(!isAllowedRequest(input,init)) throw Error('Unlisted publisher request')
    return request(String(input),init)
  }
  return withReviewed(photos.ids,async()=>{
    const lastAttemptAt=new Date().toISOString()
    let feedCount=0, candidates=[], readingOnly=[], analysis, bulletins
    const stories=await collectNews({screen:true,request:checkedRequest,social:true,publishedAtById:seen,
      async analyze(rows) {
        bulletins=await screenWire(rows,previousWire)
        analysis=await trendScores(rows,env,Date.now(),15000,previousHome?.checks,bulletins)
        return analysis.scores
      },
      onFeed:(feed,count)=>{if(count&&feed.scope!=='reading')feedCount++},
      onCandidates:(rows,extra=[])=>{candidates=rows;readingOnly=extra},
      onObserved(id,time) {
        const earlier=seen.get(id)
        if(!earlier || Date.parse(time)<Date.parse(earlier)) seen.set(id,time)
      }})
    const now=Date.now()
    if(!check)throw Error('Missing publisher page checker')
    const reading=await planReading({stories,candidates:candidates.concat(readingOnly),bulletins,previous:previousHome,check,holdMs,now})
    const {items,since}=await prepareHome({stories,candidates,photos,env,previous:previousHome,now,reading})
      .catch(async error=>{
        await onReadingFailure?.(reading.checks)
        // No URLs, publication text or account details in operator logs.
        console.warn('newsman','coverage',reading.stats.examined,reading.stats.passed,reading.stats.cached,
          'eligible',stories.filter(reading.ready).length,'illustrated',stories.filter(r=>r.imageURL&&reading.ready(r)).length,
          'held',previousHome?.rows.filter(reading.ready).length??0,'photos',photos.state.last?.attempted??0)
        throw error
      })
    // A two-hour hold fixes placement, never a revoked license or old body.
    const fresh=new Map(candidates.map(item=>[item.id,item]))
    const videoURLs=new Set()
    for(const row of items){
      const item=fresh.get(row.id)
      if(item?.video && !videoURLs.has(item.video.url) && row.title===item.title && row.url===item.url && row.source===item.source){
        row.video=item.video
        videoURLs.add(item.video.url)
      }else delete row.video
      if(item?.fullText && row.title===item.title && row.url===item.url && row.source===item.source)
        row.fullText=item.fullText
      else delete row.fullText
    }
    const updatedAt=new Date().toISOString()
    const at=Date.parse(updatedAt)
    const linked=attachVoices(items,analysis.voices,[...bulletins,...candidates],at)
    const edition=formatEdition({stories:items,bulletins,lastAttemptAt,updatedAt,feedCount})
    edition.wire=addVoiceBulletins(edition.wire,analysis.voices,at)
    edition.editionStatus.wireCount=edition.wire.length
    if(analysis.summary.voices){
      Object.assign(analysis.summary.voices,{linked,bulletins:edition.wire.filter(row=>row.voice).length})
    }
    if(!completeFront(edition.stories.filter(row=>row.englishRank || row.ranking.home)))
      throw Error('Incomplete illustrated edition')
    const leads=edition.stories.filter(row=>row.englishRank||row.ranking.home)
    if(!leads.every(reading.exported))throw Error('Missing full reading route')
    Object.defineProperty(edition,'readingChecks',{value:reading.checks})
    edition.editionStatus.reading={...reading.stats,global:edition.top.length,english:leads.filter(r=>r.englishRank).length,
      alternatives:edition.stories.filter(r=>r.readingSources?.length).length,
      ordinary:edition.stories.length-leads.length,
      ordinaryAlternatives:edition.stories.filter(r=>!r.ranking.home&&!r.englishRank&&r.readingSources?.length).length}
    edition.editionStatus.homeSince=since??updatedAt
    edition.editionStatus.homeRefreshAfter=new Date(Date.parse(since??updatedAt)+holdMs).toISOString()
    // Operator-only statistics. Never include market histories or raw
    // external search phrases in the public feed.
    Object.defineProperty(edition,'analysis',{value:analysis.summary})
    edition.editionStatus.screening='publisher-text-and-reviewed-previews'
    // Apply the same final check as the readers before replacing the last
    // known-good edition. A failed batch stays out of the public channels.
    if(!validPublishedEdition(edition))throw Error('Reader validation failed')
    return edition
  })
}
