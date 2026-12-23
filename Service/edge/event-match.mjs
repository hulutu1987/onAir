import {articleID} from '../feeds/parse.mjs'
import {publicationTime} from '../feeds/publication.mjs'
import {keywords} from '../feeds/rank.mjs'
import {sourceOf} from '../safety/portable.mjs'

// Trend clusters are deliberately broad. For a photo, compare the two reports
// directly. A chain of related links, a trending person or a topic is not proof.
const hour=3_600_000
const publisher=name=>name.replace(/^BBC (?:News|Sport)$/,'BBC')
const feature=/\b(?:roundup|podcast|opinion|explainer|editorial|commentary|newsletter|analysis|sponsored|live updates|what we know)\b|直播|综述|评论|盘点|回顾|图集/i
const omit=new Set(('the and for its has had was are were his her she who say now just out new all not but any may can why how '+
  'one two three four five six seven eight nine ten breaking latest update updates today world report reports officials time '+
  'early late last next monday tuesday wednesday thursday friday saturday sunday day days months years').split(' '))
const countries=new Set(('unitedstates china russia ukraine uk iceland egypt sudan japan europe germany france india iran israel gaza lebanon '+
  'kuwait iraq northkorea southkorea serbia taiwan').split(' '))
const broad=new Set([...countries,...('trump donald putin xi zelensky pm former minister government president official leaders foreign '+
  'ai market stock stocks price prices shares games million billion international top high major global amid').split(' ')])

// Normalise some frequent event terms across feeds, leaving publisher copy intact.
// Different actions on the same subject (a vote vs opposition, a rise vs a fall)
// must not silently borrow one another's photographs.
const actions=[
  ['approve',/\b(?:approv(?:e[sd]?|al)|passes|pass(?:ed)?|adopt(?:s|ed)?)\b|批准|通过/gi],
  ['reject',/\b(?:reject(?:s|ed)?|veto(?:es|ed)?|block(?:s|ed)?)\b|拒绝|否决/gi],
  ['react',/\b(?:regrets?|critici[sz]e[sd]?|condemns?|threatens?|countermeasures|blames?|warns?|protests?|slams?|calls?)\b|谴责|批评|反制|警告|抗议/gi],
  ['meet',/\b(?:meet(?:s|ing)?|met|talks)\b|会谈|会见|会晤/gi],
  ['cancel',/\b(?:cancel(?:s|led|ed)?|postpone[sd]?|delay(?:s|ed)?)\b|取消|推迟/gi],
  ['raise',/\b(?:ris(?:e[sn]?|ing)|rose|rais(?:e[sd]?|ing)|climbs?|hikes?|gains?|surges?)\b|上调|加息|上涨/gi],
  ['lower',/\b(?:falls?|fell|cuts?|lowers?|drops?|plunges?|slips?)\b|下调|降息|下跌/gi],
  ['launch',/\blaunch(?:es|ed)?\b|发射/gi],
  ['sue',/\bsue[sd]?\b|起诉/gi],
  ['negation',/\b(?:not|never|won['’]t|den(?:y|ies|ied))\b|否认|不会|并未/gi],
  ['attack',/\b(?:attacked|strikes?|hit|hits)\b/gi]
]
const verbs=new Set(actions.map(([key])=>key).concat(['election','explosion','earthquake','arrest','sanction','flood','ceasefire']))
const directed=new Set(['attack','react','sanction','sue'])
const legislative=new Set(['congress','house','lawmakers'])
const terms=text=>{
  let t=text.normalize('NFKC').replace(/\b(?:federal reserve|fed)\b|美联储/gi,' fed ')
    .replace(/\bbasis points?\b|基点/gi,' basispoint ').replace(/降息/g,' lower interestrate ').replace(/加息/g,' raise interestrate ')
    .replace(/\b(?:controls?|curbs?)\b/gi,' restrict ').replace(/国会/g,' congress ').replace(/法案/g,' bill ')
  for(const [key,re] of actions)t=t.replace(re,' '+key+' ')
  return new Set([...keywords(t)].filter(w=>!omit.has(w)))
}

function trusted(row) {
  return row?.review?.safety==='passed' && row.review.sourceStatus==='matched' && row.review.status!=='flagged' &&
    row.correction?.verdict!=='no' && row.oversight?.correction?.verdict!=='no' &&
    !row.kind && !row.author && !row.submittedBy && !row.forwardedBy && !row.originalID && !row.linkShared && !row.original &&
    typeof row.source==='string' && typeof row.url==='string' && row.id===articleID(row.url) &&
    (!row.platform || typeof row.handle==='string' || row.platform==='Sina') && sourceOf(row)==='matched'
}

function evidence(row) {
  const title=row?.title, date=publicationTime(row?.publishedAt)
  if(typeof title!=='string' || title.length>180 || !(date>0) || feature.test(title))return
  const words=terms(title)
  const text=title.normalize('NFKC').toLowerCase().replace(/(?<=\d),(?=\d{3}\b)/g,'')
  const normal=text.replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  const numbers=new Set(text.match(/\d+(?:\.\d+)?/g))
  const events=new Set([...words].filter(w=>verbs.has(w)))
  return {row,title,date,words,normal,numbers,events}
}

const indexes=new WeakMap()
function indexFor(rows) {
  const prior=indexes.get(rows)
  if(prior && rows.length===prior.snapshot.length && prior.snapshot.every((s,i)=>s.row===rows[i] &&
      s.title===s.row?.title && s.summary===s.row?.summary && s.stamp===s.row?.publishedAt))return prior.index
  // One screened candidate array per collection. Never keep another edition
  // alive or re-tokenise its hundreds of headlines for every missing slot.
  const index=new Map()
  for(const row of rows) {
    const e=evidence(row)
    if(!e)continue
    for(const word of e.words)if(!broad.has(word)) {
      if(!index.has(word))index.set(word,[])
      index.get(word).push(e)
    }
  }
  const snapshot=rows.map(row=>({row,title:row?.title,summary:row?.summary,stamp:row?.publishedAt}))
  indexes.set(rows,{snapshot,index})
  return index
}

const shared=(a,b)=>[...a].filter(w=>b.has(w))
const conflicts=(a,b)=>a.size && b.size && shared(a,b).length<Math.min(a.size,b.size)
const context=e=>e.context??=terms(typeof e.row.summary==='string'?e.row.summary.slice(0,200):'')
function places(e) {
  if(e.places)return e.places
  const named=[...e.title.matchAll(/\b(?:in|near|off|at|outside)\s+([A-Z][a-z]{2,})\b/g)].map(m=>m[1])
  return e.places=new Set([...terms(named.join(' ')),...shared(e.words,countries)])
}

// Reused headline templates can differ only by the name of the satellite,
// the visitor at a summit, the chamber voting or the subject of a bill.
function swappedDetail(a,b) {
  const pattern=(x,y)=>[...x].map(w=>y.has(w)?w:'_').join(' ').replace(/_(?: _)+/g,'_')
  if(pattern(a,b)!==pattern(b,a))return false
  return [...a,...b].some(w=>a.has(w)!==b.has(w) && !legislative.has(w))
}

function confidence(a,b) {
  const hours=Math.abs(a.date-b.date)/hour
  if(hours>12 || conflicts(a.numbers,b.numbers) || a.events.has('negation')!==b.events.has('negation') ||
      a.events.size && b.events.size && (a.events.size!==b.events.size || conflicts(a.events,b.events)))return 0
  const overlap=shared(a.words,b.words)
  const n=overlap.length
  if(n<3 || overlap.filter(w=>!broad.has(w)).length<2)return 0
  if(a.normal===b.normal)return 2
  const dice=2*n/(a.words.size+b.words.size)
  const coverage=n/Math.min(a.words.size,b.words.size)
  if(dice<.54 || coverage<.63 || (hours>6 && dice<.70))return 0
  // Even very similar earthquake headlines can refer to different places.
  if(conflicts(places(a),places(b)))return 0
  if(shared(a.events,directed).length) {
    const first=shared(a.words,countries)[0], other=shared(b.words,countries)[0]
    if(first && other && first!==other)return 0
  }
  if((a.words.has('house') && b.words.has('senate')) || (b.words.has('house') && a.words.has('senate')))return 0
  const contextHits=shared(context(a),context(b)).filter(w=>!broad.has(w) && !overlap.includes(w)).length
  if(contextHits<2 && n<a.words.size && n<b.words.size && swappedDetail(a.words,b.words))return 0
  if(n<4 && !(contextHits>=2 && a.events.size && b.events.size))return 0
  if(dice<.66 && contextHits<2 && !(n>=5 && coverage>=.8))return 0
  return dice+.08*coverage+.025*Math.min(3,contextHits)
}

// Return original, independently screened reports. Photo permissions, image
// origin, content moderation and uniqueness still have to pass on the donor.
export function sameEventReports(story,candidates) {
  if(!trusted(story) || !Array.isArray(candidates) || !candidates.length)return []
  const target=evidence(story)
  if(!target)return []
  const index=indexFor(candidates), nearby=new Set(), ranked=[]
  for(const word of target.words)for(const other of index.get(word)??[])nearby.add(other)
  for(const other of nearby) {
    const row=other.row
    if(row.id===story.id || row.imageRestricted || row.source===story.source)continue
    const score=confidence(target,other)
    if(score>0 && trusted(row) && publisher(row.source)!==publisher(story.source))
      ranked.push({row,score,distance:Math.abs(other.date-target.date)})
  }
  ranked.sort((a,b)=>b.score-a.score || a.distance-b.distance || a.row.id.localeCompare(b.row.id))
  const unique=new Map()
  for(const {row} of ranked)if(!unique.has(row.id))unique.set(row.id,row)
  return [...unique.values()]
}
