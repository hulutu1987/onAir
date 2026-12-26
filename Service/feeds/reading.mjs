import {articleID} from './parse.mjs'
import {publicationTime} from './publication.mjs'
import {sources,readingArticle} from './sources.mjs'
import {sourceOf,portableRisk,unsafeText,screenPublisherText} from '../safety/portable.mjs'
import {readingReports} from '../edge/event-match.mjs'

// Only canonical newsroom pages. Never follow a feed-provided redirect,
// a reader submission, or an unrelated "related stories" link.
const hosts=new Map()
for(const {source,host} of sources){
  if(!hosts.has(source))hosts.set(source,new Set())
  hosts.get(source).add(host).add('www.'+host)
}
for(const [name,host] of [['The Guardian','theguardian.com'],['Reuters','reuters.com'],['AP','apnews.com']])
  hosts.set(name,new Set([host,'www.'+host]))

// The article desk is an explicit subdomain. Keep all other subdomains closed.
hosts.get('CGTN').add('news.cgtn.com')

// UN RSS entries use a publisher-owned redirect. Resolve just the documented
// story path before requesting it. Never follow a caller-supplied redirect.
function articlePage(source,url) {
  if(source==='UN News' && /^https:\/\/news\.un\.org\/feed\/view\/(?:en|zh)\/story\/[0-9]{4}\/(?:0[1-9]|1[0-2])\/[1-9][0-9]{3,11}$/u.test(url))
    return url.replace('/feed/view/','/')
  if(source==='Crunchyroll News' && /^https:\/\/crunchyroll\.com\/news\/[a-z0-9-]+\/[0-9]{4}\/[0-9]{1,2}\/[0-9]{1,2}\/[a-z0-9-]+$/u.test(url))
    return url.replace('https://crunchyroll.com/','https://www.crunchyroll.com/')
  return url
}

export function safePage({source,url,title}={}) {
  if(typeof title!=='string'||title.trim().length<5||title.length>180||/[<>\p{Cc}]/u.test(title)||
      typeof url!=='string'||url.length>2500||!/^https:\/\/[a-z0-9.-]+\//.test(url)||
      /[\s\\#<>]|%25|%2f|%5c/i.test(url))return false
  const u=URL.parse(url)
  if(!u||!hosts.get(source)?.has(u.hostname)||u.href!==url||u.pathname.length<3)return false
  let path
  try {path=decodeURIComponent(u.pathname)} catch{return false}
  if(/\/\/|[?#\\\p{Cc}]|\/(?:users?|members?|profile|forums?|comments?|community|posts?|social|login|signin|account|redirect|proxy|share|api|feed|go|out)(?:\/|$)/iu.test(path))return false
  for(const [key,value] of u.searchParams)if(/^(?:url|next|redirect|dest|target|callback|return|token|key)$/i.test(key)||/https?:|\/\/|\\/i.test(value))return false
  return true
}

export function primaryPage(row){
  if(!row||readingArticle(row.source,row.url)||row.review?.safety!=='passed'||row.review.sourceStatus!=='matched'||row.review.status==='flagged'||
    row.kind||row.submittedBy||row.author||row.original||row.forwardedBy||row.originalID||row.linkShared||
    row.correction?.verdict==='no'||row.oversight?.correction?.verdict==='no'||
    typeof row.url!=='string'||row.id!==articleID(row.url)||sourceOf(row)!=='matched')return
  const {source,title}=row
  let url=row.url
  if(row.platform==='Bluesky'){
    const ref=row.related?.find(r=>r?.original===true&&r.source===source&&sourceOf(r)==='matched')
    if(!ref)return
    url=ref.url
  }else if(row.platform&&row.platform!=='Sina')return
  const page={source,title,url:articlePage(source,url)}
  if(safePage(page))return page
}

const verified={sourceStatus:'matched',safety:'passed'}
export const reference=({source,title,url,publishedAt})=>({source,title,url,publishedAt})

// Recompute the event match on only the four fields that survive export.
// This permits identical checks at publication, replication and DB import.
export function validReadingSources(row,now) {
  const list=row?.readingSources
  if(!Array.isArray(list)||list.length<1||list.length>2||!primaryPage(row))return false
  const distinct=new Set()
  for(const ref of list){
    if(!ref||Object.keys(ref).length!==4||!safePage(ref)||!(publicationTime(ref.publishedAt)<=now)||
        distinct.has(ref.source)||unsafeText(ref.title)||portableRisk([row.title,ref.title]))return false
    const candidate={...reference(ref),id:articleID(ref.url),review:verified,
      ...(ref.source==='Sina News'&&{platform:'Sina'})}
    if(!readingReports(row,[candidate]).length)return false
    distinct.add(ref.source)
  }
  return true
}

// The standalone collector has no page-probing workers. Compare each ranked
// story with the original pool, including reports folded into the same event.
// Phones check readability and restrictions before showing a linked article.
export function localReadingSources(stories,candidates,now) {
  const pool=screenPublisherText(candidates.filter(item=>{
    const age=now-publicationTime(item.publishedAt)
    return age>=0&&age<86_400_000&&(!item.platform||item.platform==='Sina')&&
      !item.owner&&!item.userID&&(!item.review||primaryPage(item))
  }))
  return stories.map(({readingSources,...story})=>{
    if(!primaryPage(story)||story.owner||story.userID)return story
    const refs=[]
    for(const item of readingReports(story,pool)){
      const ref=reference(item)
      if(!validReadingSources({...story,readingSources:[ref]},now))continue
      // BBC News and BBC Sport share an outlet, as in the mobile readers.
      if(refs.some(r=>r.source===ref.source||!hosts.get(r.source).isDisjointFrom(hosts.get(ref.source))))continue
      refs.push(ref)
      if(refs.length===2)break
    }
    if(refs.length)story.readingSources=refs
    return story
  })
}
