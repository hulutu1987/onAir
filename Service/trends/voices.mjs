import {collectTruth} from '../feeds/truth-source.mjs'
import {collectX,xLink,xPeople} from '../feeds/x-source.mjs'
import {voiceRef,validVoiceRef} from '../feeds/voices.mjs'
import {portableRisk,unsafeText} from '../safety/portable.mjs'
import {keywords,match} from '../feeds/rank.mjs'

const hour=3600000
const generic=new Set(('the for are but has was who its and had not she his him her our you all any one two three four five six seven eight nine ten zero '+
  'were been new now next last which where how while would should also can here just day month again now today yesterday tomorrow about years since very '+
  'back made like best great much many thanks thank good every only under against never did way out there other make even time right said say tells told '+
  'world government prime minister news latest announces announcement administration former unitedstates china india russia ukraine iran israel europe '+
  'attack market markets election donald trump musk elon white house american america 全球 国际 最新 美国 中国').split(' '))
const terms=words=>[...words].filter(w=>w.length>=3&&!generic.has(w)&&!/^\d/.test(w))
const amounts=text=>[...text.matchAll(/(?:[$£€]\s*\d[\d,.]*|\b\d+(?:\.\d+)?\s*(?:%|percent\b|million\b|billion\b|trillion\b))/gi)]
  .map(m=>m[0].toLowerCase().replace(/[,\s]|[.,]$/g,'').replace('percent','%'))
const clashes=(a,b)=>a.length&&b.length&&!a.some(n=>b.includes(n))
const overlap=(a,b)=>a.filter(w=>b.has(w))
const risky=s=>unsafeText(s)||portableRisk([s])||/\b(?:sponsored|giveaway|discount code|buy now|promo code|paid partnership)\b|#ad\b/i.test(s)

// Keep unordered, bounded features for only one sampling interval. No post
// text, engagement numbers, attached media or externally supplied HTML.
export function featuresOf(posts,now){
  const results=[],seen=new Set()
  for(const post of posts.slice(0,24)){
    const ref=voiceRef(post,now),text=post?.text
    if(!ref||seen.has(ref.url)||typeof text!=='string'||text.length<18||text.length>2000||
      /^(?:@|RT\b|retruth\b|repost\b)|[<>\p{Cc}\p{Cf}]/iu.test(text)||risky(text))continue
    const person=new Set(keywords(ref.source+' '+ref.handle))
    const words=terms(keywords(text)).filter(w=>!person.has(w)&&w.length<=48).slice(0,140).sort()
    if(words.length<2)continue
    seen.add(ref.url)
    results.push({ref,words,amounts:amounts(text).slice(0,12)})
  }
  return results
}

// Only public editorial citations from the last ranking request. They
// determine the order of X lookups, never a post's rank or eligibility.
export function discovery(items,now){
  const links=new Set(),priority=new Set()
  for(const row of items){
    if(row.platform||!(row.date<=now&&now-row.date<6*hour))continue
    for(const raw of row.figureLinks??[]){
      const url=xLink(raw)
      if(!url||links.size>=128)continue
      links.add(url)
      priority.add('@'+url.split('/')[3])
    }
  }
  return {at:now,links:[...links],priority:[...priority].filter(x=>Object.hasOwn(xPeople,x))}
}

export async function sampleVoices(input,now=Date.now(),request=fetch){
  const hints=input?.at<=now&&now-input.at<15*60000?input:{}
  // A status number is sufficient for operators. Never keep HTTP bodies,
  // response headers, credentials or the request path in the diagnostic.
  const status={truthRSS:0,truthArchive:0}
  const archiveRequest=async(url,options)=>{
    const response=await request(url,options)
    status[new URL(url).hostname==='ix.cnn.io'?'truthArchive':'truthRSS']=response.status
    return response
  }
  let reachable=false
  const xRequest=async(url,options)=>{
    const response=await request(url,options)
    if(response.ok&&new URL(url).hostname==='publish.x.com')reachable=true
    return response
  }
  const [truth,x]=await Promise.allSettled([collectTruth({now,request:archiveRequest}),
    collectX({now,request:xRequest,links:hints.links,priority:hints.priority})])
  const a=truth.value??[],b=x.value??[]
  const posts=featuresOf([...a,...b],now)
  return {at:now,posts,stats:{...status,truth:a.length,x:b.length,screened:posts.length,
    citations:hints.links?.length??0,truthAvailable:truth.status==='fulfilled',xAvailable:reachable}}
}

// A public figure can never create an event, train the weights, vote for
// themselves or qualify on a name alone. Require a specific topic in the
// headline and either distinct coverage or matching multi-market searches.
export function selectVoices(events,sample,now,history=[]){
  if(!sample||!(sample.at<=now&&now-sample.at<12*60000))return []
  const posts=sample.posts.filter(p=>validVoiceRef(p.ref,now)).map(p=>({...p,set:new Set(p.words)}))
  if(!posts.length)return []
  // A newsroom may have rotated a widely reported event out of RSS.
  // Never add these older observations to rankings, training or searches.
  const historic=history.filter(r=>!r.platform&&!r.voice&&r.date<=now&&now-r.date<12*hour)
    .map(r=>({...r,words:keywords(r.title),normal:r.title.normalize('NFKC').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu,' ').trim(),agency:r.source.replace(/^BBC (?:News|Sport)$/,'BBC')}))
  const choices=[]
  for(const {group,hits} of events){
    const media=group.items.filter(r=>!r.platform&&now-r.date<6*hour&&!risky(r.title+' '+(r.summary??'')))
    if(!media.length)continue
    for(const post of posts){
      const matches=[]
      for(const row of media){
        const direct=row.figureLinks?.includes(post.ref.url)
        const headline=terms(row.words),core=overlap(headline,post.set)
        if(!core.length)continue
        const combined=row.title+' '+(row.summary??'')
        if(clashes(post.amounts,amounts(combined)))continue
        const shared=new Set([...core,...overlap(terms(keywords(row.summary??'')),post.set)])
        const strong=direct?shared.size>=2:core.length>=2&&shared.size>=3&&
          (core.length>=3||core.length>=headline.length*.5||shared.size>=4)
        matches.push({row,core,shared,strong,direct})
      }
      for(const m of matches){
        if(!m.strong)continue
        const {row,core}=m
        const corroborated=matches.some(b=>b.row.agency!==row.agency&&b.row.normal!==row.normal&&
          overlap(core,b.shared).length>=(b.core.length>=2?2:3))
        const markets=new Set()
        for(const [geo,words] of hits.get(row.id).topics??[]){
          if(overlap(core,words).length>=2)markets.add(geo)
        }
        // An archive-only match cannot revive an old story. Require both
        // a recent post and a fresh report, with two more distinct desks
        // matching the same specific headline terms, dates and quantities.
        const companions=[]
        if(core.length>=3&&now-row.date<4*hour&&now-Date.parse(post.ref.publishedAt)<4*hour){
          const agencies=new Set([row.agency]),titles=new Set([row.normal])
          for(const prior of historic){
            if(agencies.has(prior.agency)||titles.has(prior.normal)||prior.id===row.id||
                overlap(core,prior.words).length<3||match(row,prior)<.52||
                clashes(amounts(prior.title),amounts(row.title))||clashes(post.amounts,amounts(prior.title)))continue
            agencies.add(prior.agency)
            titles.add(prior.normal)
            companions.push(prior.id)
            if(companions.length===4)break
          }
        }
        if(!corroborated&&markets.size<2&&companions.length<2)continue
        choices.push({id:row.id,ref:post.ref,companions,event:group.anchor.id,date:row.date,
          strength:(m.direct?10:0)+Math.min(5,core.length)+Number(corroborated)+Math.min(2,markets.size)})
      }
    }
  }
  const chosen=[],used=new Set(),authors=new Set()
  for(const m of choices.sort((a,b)=>b.strength-a.strength||b.date-a.date||a.id.localeCompare(b.id))){
    const author=m.ref.source.split(' · ')[0]
    if(used.has(m.event)||authors.has(author))continue
    used.add(m.event)
    authors.add(author)
    chosen.push({id:m.id,ref:m.ref,...(m.companions.length>=2&&{companions:m.companions})})
    if(chosen.length===4)break
  }
  return chosen
}


// Only a transport failure, timeout or 5xx may trigger one early recheck.
// For an inaccessible or withdrawn post just omit it from the new edition.
export function retrySample(sample,now){
  const s=sample?.stats
  return s?.truthAvailable===false&&!s.rechecked&&now-sample.at>=90000&&
    [s.truthRSS,s.truthArchive].some(n=>n===0||n===408||n>=500)&&
    ![s.truthRSS,s.truthArchive].some(n=>n>=400&&n<500&&n!==408)
}
