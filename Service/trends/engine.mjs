import {selectVoices} from './voices.mjs'
import {keywords,match} from '../feeds/rank.mjs'
import {createHash} from 'node:crypto'

const minute=60000, hour=60*minute
const fingerprint=s=>createHash('sha256').update(s).digest('hex').slice(0,24)
const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
const common=new Set(('news live world today latest breaking election unitedstates china russia ukraine europe uk india trump ai '+
  'update stock stocks market markets attack government report reports price prices results game games football weather '+
  'christmas holiday watch video president minister says announces faces back after first 全球 国际 最新 中国 美国 日本').split(' '))
const distinctive=s=>!common.has(s) && s.length>1
const bound=(v,max=1)=>Number.isFinite(v)?Math.min(max,Math.max(0,v)):0
const round=v=>Math.round(v*100)/100
const labels=['search','network','coverage','regional']
const groupBy=(map,key,item)=>{
  if(!map.has(key))map.set(key,[])
  map.get(key).push(item)
}
function makeIndex(boards,now) {
  const index=new Map(),providers={},markets={},regions=new Set()
  for(const [key,b] of Object.entries(boards)) {
    if(!(b.at<=now && now-b.at<30*minute) || !b.rows?.length)continue
    providers[b.provider]=(providers[b.provider]||0)+b.rows.length
    if(b.geo) {
      markets[key]={hour:b.hour,count:b.rows.length,at:b.at}
      regions.add(b.region)
    }
    for(const signal of b.rows) {
      const value=bound(signal.strength+bound(signal.rise,.2))*(b.relative??1)*2**(-(now-b.at)/(20*minute))
      for(const [i,title] of [signal.label,...signal.related].entries()) {
        const words=keywords(title)
        if(!words.size)continue
        const probe={words,title:normalize(title),geo:b.geo,provider:b.provider,region:b.region,value,
          query:i===0 && !!b.geo,related:i!==0}
        for(const word of words) if(distinctive(word)) groupBy(index,word,probe)
      }
    }
  }
  return {index,providers,markets,regions:regions.size}
}
function signalMatch(row,probe) {
  const parts=[...probe.words]
  const shared=parts.filter(x=>row.words.has(x))
  if(!shared.some(distinctive))return false
  if(probe.query && shared.length===parts.length) {
    if(parts.length>=2)return true
    // Do not let a place, acronym or general term trigger the whole market.
    const word=parts[0]
    return (word.length>=6 || (word.length>=4 && /\p{Script=Han}/u.test(word))) &&
      (row.normal.includes(probe.title) && (/\p{Script=Han}/u.test(word) ||
      (' '+row.normal+' ').includes(' '+probe.title+' '))) && probe.title===word
  }
  const n=shared.length
  return n>=3 && shared.filter(distinctive).length>=2 &&
    (n>=4 && n/Math.min(parts.length,row.words.size)>=.55 || 2*n/(parts.length+row.words.size)>=.51)
}
function boardHits(item,index) {
  const candidates=new Set(),search=new Map(),social=new Map(),places=new Set()
  for(const word of item.words) {
    for(const probe of index.get(word)??[]) candidates.add(probe)
  }
  const topics=[]
  let local=0
  for(const p of candidates) {
    if(!signalMatch(item,p))continue
    if(p.geo&&p.words.size>=2)topics.push([p.geo,p.words])
    const target=p.geo?search:social, key=p.geo??p.provider
    const value=p.value*(p.related ? .78 : 1)
    target.set(key,Math.max(target.get(key)||0,value))
    if(p.region)places.add(p.region)
    if(p.geo && p.region===item.region)local=Math.max(local,value)
  }
  const total=map=>[...map.values()].reduce((a,b)=>a+b,0)
  return {topics,markets:search.size,platforms:social.size,
    search:bound(.52*total(search)+.13*places.size),network:bound(.72*total(social)),local}
}

function publisherRows(rows,now) {
  const unique=new Map()
  for(const row of rows) {
    if(!/^feed-[a-f0-9]{24}$/.test(row.id) || !(row.date<=now && now-row.date<6*hour) ||
       !row.source || typeof row.title!=='string'|| !row.title || row.title.length>500 || unique.has(row.id))continue
    const normal=normalize(row.title)
    unique.set(row.id,{...row,normal,words:keywords(row.title),
      agency:row.source.replace(/^BBC (?:News|Sport)$/,'BBC'),network:row.platform||'Media'})
  }
  return [...unique.values()].sort((a,b)=>a.date-b.date||a.id.localeCompare(b.id))
}

// Count distinct independent reports once. One syndicated headline, even
// across multiple networks, is not evidence of a separate news event.
function cluster(rows) {
  const index=new Map(),groups=[]
  for(const row of rows) {
    let best=null,high=0
    const candidates=new Set()
    for(const word of row.words) if(distinctive(word))
      for(const group of index.get(word)??[]) candidates.add(group)
    for(const group of candidates) {
      const similarity=match(row,group.anchor)
      if(similarity>high) {best=group;high=similarity}
    }
    if(!best) {
      best={anchor:row,items:[],reports:[],desks:new Set(),titles:new Set()}
      groups.push(best)
      for(const word of row.words)if(distinctive(word))groupBy(index,word,best)
    }
    best.items.push(row)
    if(!best.desks.has(row.agency)&&!best.titles.has(row.normal)) {
      best.desks.add(row.agency)
      best.titles.add(row.normal)
      best.reports.push(row)
    }
  }
  return groups
}

// Aggregate by the event region and the actual ingest channel. Compare new
// events per 15 minutes to that region's preceding 45-minute rate, smoothed
// with a small prior. Avoid rewarding a burst of posts by the same desk.
function windows(groups,now) {
  const regions={},platforms={}
  const count=(table,key,date)=>{
    const age=now-date
    const cell=table[key]??={last15:0,previous45:0,last6h:0}
    cell.last6h++
    if(age<15*minute)cell.last15++
    else if(age<hour)cell.previous45++
  }
  for(const group of groups) {
    const networks=new Set()
    for(const item of group.items) if(!networks.has(item.network)){
      networks.add(item.network)
      count(platforms,item.network,item.date)
    }
    count(regions,group.anchor.region,group.anchor.date)
  }
  return {regions,platforms}
}
const growth=cell=>cell?bound(((cell.last15+2)/(cell.previous45/3+2)-1)/2):0

// Evaluate a snapshot once, at least half an hour later. The target is a
// subsequent report by another publisher, independent of impressions or taps.
// Do not infer a negative example when an event dropped out of the input.
function updateWeights(state,events,now) {
  const memory=state.model??{samples:0,positives:0,outcomes:{},cohorts:[]}
  for(const k of labels)memory.outcomes[k]??={hits:0,total:0}
  const current=new Map()
  for(const event of events)for(const row of event.group.items) current.set(row.id,event.group)
  const next=[]
  for(const cohort of memory.cohorts) {
    const age=now-cohort.at
    if(age<30*minute) {next.push(cohort);continue}
    if(age>50*minute)continue
    for(const [id,features,desks] of cohort.items) {
      const group=current.get(id)
      if(!group)continue
      const hit=Number(group.reports.some(x=>x.date>cohort.at && x.date<=cohort.at+30*minute && !desks.includes(x.agency)))
      memory.samples=memory.samples*.998+1
      memory.positives=memory.positives*.998+hit
      for(const key of labels) {
        const record=memory.outcomes[key]
        record.total=record.total*.998+features[key]
        record.hits=record.hits*.998+features[key]*hit
      }
    }
  }
  if(!memory.last || now-memory.last>=10*minute) {
    const items=events.filter(x=>now-x.group.anchor.date<10*minute).slice(-100)
      .map(e=>[e.group.anchor.id,e.features,[...e.group.desks]])
    next.push({at:now,items})
    memory.last=now
  }
  memory.cohorts=next.slice(-5)
  state.model=memory
  const weights={}
  const base=(memory.positives+2)/(memory.samples+10)
  for(const k of labels) {
    const {hits,total}=memory.outcomes[k]
    const rate=(hits+20*base)/(total+20)
    weights[k]=memory.samples<40 || total<6 ? 1 : round(Math.max(.85,Math.min(1.15,1+(rate-base)*.7)))
  }
  return {weights,observations:Math.round(memory.samples)}
}

import {readerScores} from './ratings.mjs'
export function analyze(rows,boards,state={},now=Date.now(),sample,history=[],feedback=[]) {
  const adjustment=readerScores(feedback,now)
  const data=publisherRows(rows,now),groups=cluster(data)
  const {index,providers,markets,regions:marketRegions}=makeIndex(boards,now)
  const {regions,platforms}=windows(groups,now)
  const socialPrevious=state.actions??{}
  const actions={}
  const events=groups.map(group=>{
    const features={search:0,network:0,coverage:0,regional:0}
    const reports=group.reports.filter(item=>now-item.date<hour)
    const instant=reports.filter(item=>now-item.date<15*minute)
    const spread=new Set(reports.map(item=>item.network)).size
    features.coverage=bound(.29*Math.log2(Math.max(1,reports.length))+.18*Math.max(0,instant.length-1)+.10*Math.max(0,spread-1))
    const hits=new Map()
    for(const row of group.items) {
      const match=boardHits(row,index)
      hits.set(row.id,match)
      features.search=Math.max(features.search,match.search)
      features.network=Math.max(features.network,match.network)
      if(row.platform && Number.isSafeInteger(row.socialActions) && row.socialActions>=0) {
        const prev=socialPrevious[row.id]
        if(prev && prev.at<now && now-prev.at<20*minute) {
          const perMinute=(row.socialActions-prev.n)/Math.max(1,(now-prev.at)/minute)
          features.network=Math.max(features.network,.45*bound(Math.log1p(Math.max(0,perMinute))/4))
        }
        actions[row.id]={at:now,n:row.socialActions}
      }
      const local=.6*match.local+.25*growth(regions[row.region])+.15*growth(platforms[row.network])
      features.regional=Math.max(features.regional,bound(local))
    }
    return {group,features,hits}
  })
  const {weights,observations}=updateWeights(state,events,now)
  state.actions=actions
  const strengths={search:26,network:15,coverage:19,regional:6}
  const voices=selectVoices(events,sample,now,history)
  const selected=new Set(voices.map(v=>v.id))
  const rankings=[]
  for(const {group,features,hits} of events) {
    const raw=labels.reduce((n,key)=>n+features[key]*weights[key]*strengths[key],0)
    for(const item of group.items) {
      const h=hits.get(item.id)
      const boost=round(bound(raw+(selected.has(item.id)?3:0),45))
      const readerBoost=adjustment(item)
      rankings.push({id:item.id,boost,...(readerBoost&&{readerBoost}),searchMarkets:h.markets,trendPlatforms:h.platforms})
    }
  }
  rankings.sort((a,b)=>b.boost-a.boost||a.id.localeCompare(b.id))
  const summary={at:now,candidates:data.length,events:groups.length,sources:new Set(data.map(x=>x.agency)).size,
    providers,markets,marketRegions,regions,platforms,weights,observations,
    searchHits:rankings.filter(s=>s.searchMarkets).length,networkHits:rankings.filter(s=>s.trendPlatforms).length,
    trendHits:rankings.filter(s=>s.boost>=1).length}
  const previous=state.previous??{}
  const active=rankings.filter(x=>x.boost>=1).slice(0,100)
  summary.rising=active.filter(x=>previous[x.id]!==undefined && x.boost>previous[x.id]+1).length
  summary.leaders=active.slice(0,10).map(x=>fingerprint(x.id))
  state.previous=Object.fromEntries(active.map(x=>[x.id,x.boost]))
  if(sample)summary.voices={at:sample.at,...sample.stats,archive:history.length,selected:voices.length}
  return {rankings,summary,voices}
}
