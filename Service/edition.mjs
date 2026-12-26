import {validVideo} from './feeds/video.mjs'
import {isVoice} from './feeds/voices.mjs'
import {collectNews} from './feeds/index.mjs'
import {sources} from './feeds/sources.mjs'
import {platformStatus,publisherLink} from './feeds/social.mjs'
import {publicationTime} from './feeds/publication.mjs'
import {screenWire,publicWire} from './feeds/wire.mjs'
import {uniqueCovers} from './feeds/covers.mjs'
import {readCover} from './safety.mjs'
import {validReadingSources,reference,localReadingSources} from './feeds/reading.mjs'
import {validText} from './feeds/text.mjs'
import {Buffer} from 'node:buffer'

const iso = () => new Date().toISOString()
const feedTotal = sources.filter(feed=>feed.scope!=='reading').length
const pick = (row, keys) => Object.fromEntries(keys.split(' ').filter(k => row[k] == null ||
  ['string','boolean','number'].includes(typeof row[k])).map(k => [k,row[k]]))
const safeLink = href => {
  const url = URL.parse(href)
  return url?.protocol === 'https:' && !url.port && !url.username && !url.password
}

// Only fresh results from the publisher collector can enter the export. Never serialize
// a personalized feed, a SQL row, an environment object or a reader-provided submission.
function publicStory(row, now) {
  if (!/^feed-[a-f0-9]{24}$/.test(row.id) || row.kind || row.author || row.submittedBy ||
      row.forwardedBy || row.originalID || row.linkShared || !safeLink(row.url) ||
      row.review?.safety !== 'passed' || !(publicationTime(row.publishedAt) <= now) ||
      !row.title || !row.source || ![row.title,row.body,row.summary,row.source,row.topic,row.region].every(s=>typeof s==='string'))
    throw Error('Unscreened or invalid publisher record')
  const story = pick(row,'id publishedAt title summary body topic region source url platform handle country englishRank score')
  if(row.review.sourceStatus==='matched' && validVideo(row.video,row.source))story.video=row.video
  if(row.readingSources&&validReadingSources(row,now))story.readingSources=row.readingSources.map(reference)
  if(row.fullText && validText(row.fullText,row)) {
    const {paragraphs,byline,license,licenseURL}=row.fullText
    story.fullText={paragraphs:[...paragraphs],byline,license,licenseURL}
  }
  story.ranking = pick(row.ranking,'version language scope position headlineOnly socialActions recentSources networkMomentum readerInterest home trendBoost readerBoost searchMarkets trendPlatforms')
  story.review = pick(row.review,'status sourceStatus reason safety reviewedAt compared aligned')
  story.related = row.related.filter(x=>safeLink(x.url) && (x.original===true ?
    row.platform==='Bluesky' && x.source===row.source && !x.publishedAt &&
      publisherLink(row.handle?.slice(1),x.url)===x.url : publicationTime(x.publishedAt)<=now))
    .map(x=>pick(x,isVoice(x)?'source title url publishedAt platform handle':'source title url publishedAt platform handle original'))
  if (/^\/media\/safe-[a-f0-9]{64}$/.test(row.imageURL) && safeLink(row.imageSourceURL) &&
      typeof row.imageCredit==='string' && row.imageCredit && readCover(row.imageURL.slice(7))) {
    Object.assign(story, pick(row,'imageURL imageCredit imageSourceURL imagePublisher'))
  }
  return story
}

export function formatEdition({stories:items, bulletins=[], lastAttemptAt, updatedAt, feedCount, lastFailureAt=null}) {
  const now=publicationTime(updatedAt)
  if (!(now <= Date.now()) || !(publicationTime(lastAttemptAt)<=now) || !Number.isInteger(feedCount) ||
      feedCount<1 || feedCount>feedTotal) throw Error('No usable fetch')
  const stories=uniqueCovers(items.map(row=>publicStory(row,now)))
  // Leave room for headlines, the wire and the mobile transport envelope.
  // Only whole articles count. Other articles use the on-device reader.
  let remaining=350_000
  for(const row of stories)if(row.fullText) {
    const size=Buffer.byteLength(JSON.stringify(row.fullText))*(row.ranking.home?2:1)
    if(size>remaining)delete row.fullText
    else remaining-=size
  }
  const wire=publicWire(bulletins,now)
  const counts=new Map()
  for(const row of stories) counts.set(row.source,1+(counts.get(row.source)??0))
  const top=stories.filter(x=>x.ranking.home)
  if(top.length!==10 || stories.filter(x=>x.englishRank).length!==10 ||
      new Set(stories.map(x=>x.id)).size!==stories.length || new Set(stories.map(x=>x.url)).size!==stories.length)
    throw Error('Incomplete or duplicate edition')
  return {updatedAt, wire, editionOrigin:'live', editionStatus:{
    wireCount:wire.length,
    lastAttemptAt, lastSuccessAt:updatedAt, lastFailureAt, feedCount, feedTotal,
    sourceCount:counts.size, storyCount:stories.length, coverCount:stories.filter(x=>x.imageURL).length,
    sources:[...counts].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name))
  }, platforms:[{platform:'Sina',configured:true,mode:'public'},...platformStatus()], stories,top,
  me:{id:'',status:'guest',points:0}}
}

export async function collectEdition(publishedAtById=new Map(),lastFailureAt=null,previousWire=[]) {
  const lastAttemptAt=iso()
  let feedCount=0, candidates=[], readingOnly=[]
  const stories=await collectNews({screen:true,publishedAtById,onFeed:(feed,n)=>{if(n&&feed.scope!=='reading')feedCount++},
    onCandidates(rows,extra) {candidates=rows;readingOnly=extra},
    onObserved(id,time) {
      const prior=publishedAtById.get(id)
      if(!prior || Date.parse(time)<Date.parse(prior)) publishedAtById.set(id,time)
    }})
  const bulletins=await screenWire(candidates,previousWire)
  const updatedAt=iso()
  const items=localReadingSources(stories,candidates.concat(readingOnly),Date.parse(updatedAt))
  return formatEdition({stories:items,bulletins,lastAttemptAt,updatedAt,feedCount,lastFailureAt})
}
