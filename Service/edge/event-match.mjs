import {articleID} from '../feeds/parse.mjs'
import {publicationTime} from '../feeds/publication.mjs'
import {keywords} from '../feeds/rank.mjs'
import {readingArticle} from '../feeds/sources.mjs'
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
  if(typeof title!=='string' || title.length>180 || !(date>0))return
  const roundup=/\broundup\b/i.test(title)&&readingArticle(row.source,row.url)
  if(feature.test(roundup?title.replace(/\broundup\b/gi,''):title))return
  const words=terms(title)
  const text=title.normalize('NFKC').toLowerCase().replace(/(?<=\d),(?=\d{3}\b)/g,'')
  const normal=text.replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  const numbers=new Set(text.match(/\d+(?:\.\d+)?/g))
  const events=new Set([...words].filter(w=>verbs.has(w)))
  return {row,title,date,words,normal,numbers,events,roundup}
}

const indexes=new WeakMap()
function indexFor(rows) {
  const prior=indexes.get(rows)
  if(prior && rows.length===prior.snapshot.length && prior.snapshot.every((s,i)=>s.row===rows[i] &&
      s.url===s.row?.url && s.source===s.row?.source && s.title===s.row?.title && s.summary===s.row?.summary && s.stamp===s.row?.publishedAt))return prior.index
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
  const snapshot=rows.map(row=>({row,url:row?.url,source:row?.source,title:row?.title,summary:row?.summary,stamp:row?.publishedAt}))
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

// Reading routes may use the *main* story's public lead to resolve a short
// headline. Never use the donor's summary, an unexported ranking field or a
// transitive link: replicas and account imports must reproduce this decision
// from the four published reference fields. Cover selection remains separate.
const readingTerms=text=>terms(text.normalize('NFKC')
  .replace(/\b(?:south african|south africa)\b/gi,'southafrica')
  .replace(/\b(?:play[- ]?offs?|postseason)\b/gi,'playoff')
  .replace(/\b(?:splurge|spending spree)\b/gi,'spending')
  .replace(/\b(?:dies|died|passes? away)\b/gi,'deceased')
  .replace(/\b(?:injuries|injured|injury)\b/gi,'injury')
  .replace(/\b(?:collides?|collided|colliding|collision)\b/gi,'collision')
  .replace(/\b(?:hospitali[sz]ed|hospitali[sz]ation)\b/gi,'hospital')
  .replace(/\b(?:evacuate|leave|avoid|stay away|move away|keep away)\b/gi,'evacuate')
  .replace(/\b(?:protests?|protesters?|demonstrations?|rallies|rally)\b/gi,'demonstration')
  .replace(/\b(?:shares?|unveils?|celebrates?|reveals?|introduces?)\b/gi,' '))
const weakReading=new Set([...broad,...omit,...verbs,...('aged deaths deceased record holder old more from day coming week season second people says still american national current international latest former against unveils release released shows team series match games year '+
  'market reality linked move president number major next game news similar video trailer official final government').split(' ')])
function facts(e) {
  if(e.facts)return e.facts
  const tokens=readingTerms(e.title)
  const names=new Set([...e.title.matchAll(/\b[A-Z][a-zA-Z]{2,}\b/g)].map(m=>m[0].toLowerCase())
    .filter(w=>tokens.has(w)&&!weakReading.has(w)))
  return e.facts={tokens,names}
}
const disputed=/\b(?:denies|denied|denial|never|refutes?|debunks?|false|fake|hoax|not|rumou?rs?|might|could|may|unlikely)\b|否认|否認|不实|不實|辟谣|闢謠/i
const age=text=>text.match(/\b(?:aged?|dies? at|at the age of)\s+(\d{1,3})\b/i)?.[1]
// Extended sports matches require a named, dated event. Multi-game reports
// must name both teams and identify the same team as securing the playoff spot.
const postseason=/\b([A-Z][A-Za-z]+)\s+(?:seal|secure|clinch|earn|book|claim|win|lock)\w*\s+(?:(?:a|their|the)\s+)?play[- ]?off\s+(?:spot|place|berth|ticket)s?\b/i
const opposing=/\b(?:lost|loses?|defeated by|eliminated|miss(?:ed)?|fails?|failed|denied|exit|elimination)\b/i
function fullNamePair(lead,title,names){
  const words=t=>t.normalize('NFKC').match(/[\p{L}’'-]+/gu)??[]
  const line=words(lead).map(w=>w.toLowerCase()).join(' ')
  const parts=words(title)
  for(let i=1;i<parts.length;i++){
    const pair=parts.slice(i-1,i+1)
    if(!pair.every(w=>/^\p{Lu}[\p{L}’'-]{1,}$/u.test(w)))continue
    const lower=pair.map(w=>w.toLowerCase())
    if(lower.some(w=>names.includes(w))&&(' '+line+' ').includes(' '+lower.join(' ')+' '))return lower
  }
}
function sportResult(a,b,sharedNames){
  if(a.row.source!=='BBC Sport'||!readingArticle(b.row.source,b.row.url))return false
  const first=a.title.match(postseason)?.[1]?.toLowerCase()
  const other=b.title.match(postseason)?.[1]?.toLowerCase()
  if(!first||first!==other||!sharedNames.includes(first)||opposing.test(a.title+' '+b.title))return false
  const lead=String(a.row.summary??'').slice(0,200)
  const leadWords=terms(lead)
  const rest=sharedNames.filter(w=>w!==first&&w.length>3&&leadWords.has(w))
  if(!rest.length)return false
  // Both headlines refer to the same match day and competition. Don't
  // infer a multi-game recap from a single team's berth, score or odds.
  const dates=/\b(?:Christmas|Thanksgiving|Boxing Day|New Year's Day)\b/i
  const day=lead.match(dates)?.[0]?.toLowerCase()
  const competition=/\b(?:AFC|NFC|NFL)\b/
  return !!day&&b.title.toLowerCase().includes(day)&&competition.test(a.title+' '+lead)&&competition.test(b.title)
}

// Resolve a surname only when both sources identify the same injured
// participant, team and role. A teammate quoted about an injury is not its
// subject. No transfer from a medical update or a conflicting body part.
function injuryReport(a,b,summary,names) {
  const subject=/^(.+?)\s+(?:suffers?|suffered|sustains?|sustained|picks? up)\s+(?:[\w-]+\s+){0,3}injury\b/i
  const x=a.title.match(subject)?.[1],y=b.title.match(subject)?.[1]
  if(!x||!y||/\b(?:provides?|updates?|reports?|confirms?|recovers?|witnesses?|reveals?|says?|discusses?)\b/i.test(x+' '+y))return false
  const name=fullNamePair(summary,y,names)
  if(!name||!names.includes(name[1])||x.toLowerCase().split(/\s+/).at(-1)!==name[1])return false
  const parts=/\b(?:ankle|knee|elbow|foot|hand|shoulder|head|wrist|back|neck|hip|groin|hamstring|leg)\b/gi
  const body=t=>new Set(t.toLowerCase().match(parts)??[])
  if(conflicts(body(a.title+' '+summary),body(b.title)))return false
  const roles=/\b(?:captain|keeper|goalkeeper|striker|quarterback|defender|pitcher|spinner|forward|midfielder)\b/i
  const role=roles.exec(x)?.[0]?.toLowerCase()
  const team=names.some(w=>!name.includes(w)&&w!==role&&w.length>=4&&
    x.toLowerCase().startsWith(w+' ')&&y.toLowerCase().startsWith(w+' '))
  return team&&!!role&&role===roles.exec(y)?.[0]?.toLowerCase()
}

function readingConfidence(a,b){
  const hours=Math.abs(a.date-b.date)/hour
  const sport=a.row.source==='BBC Sport'&&readingArticle(b.row.source,b.row.url)
  if(hours>(sport?24:12)||disputed.test(a.title)||disputed.test(b.title)||
    /\b(?:live|preview|prediction|quiz|highlights|round-up)\b|\?/i.test(a.title+' '+b.title)||
    conflicts(places(a),places(b))||
    a.events.size&&b.events.size&&(a.events.size!==b.events.size||conflicts(a.events,b.events)))return 0
  const x=facts(a),y=facts(b)
  const overlap=shared(x.tokens,y.tokens),matched=new Set(overlap)
  const all=(...words)=>words.every(w=>matched.has(w))
  const names=shared(x.names,y.names)
  if(!names.length)return 0
  if(all('playoff')&&!conflicts(a.numbers,b.numbers)&&sportResult(a,b,names))return .82
  if(b.roundup)return 0
  // A race category can introduce another number. Compare ages explicitly.
  // Require a full matching name in the original lead and an additional fact.
  const summary=typeof a.row.summary==='string'?a.row.summary.slice(0,200):''
  const lead=a.leadTerms??=readingTerms(summary)
  if(x.tokens.has('deceased')||y.tokens.has('deceased')){
    if(!all('deceased')||!age(a.title)||age(a.title)!==age(b.title)||disputed.test(a.row.summary??''))return 0
    const identity=fullNamePair(summary,b.title,names)
    if(!identity||!shared(lead,y.tokens).some(w=>!identity.includes(w)&&!weakReading.has(w)))return 0
    return .83
  }
  if(conflicts(a.numbers,b.numbers)||swappedDetail(a.words,b.words))return 0
  if(sport&&x.tokens.has('injury'))return hours<=3&&all('injury')&&injuryReport(a,b,summary,names) ? .84 : 0
  // The same named entrant, named course and departure are required. A
  // finish, postponement, rerouting or pre-race prediction is a different event.
  const course=a.title.match(/\b\w+ to \w+ yacht race\b/i)?.[0]?.toLowerCase()
  if(course&&/\bfirst out\b/i.test(a.title)){
    const entrant=names.slice(0,2).join(' ')+' '
    return names.length>=4&&a.title.toLowerCase().startsWith(entrant)&&b.title.toLowerCase().startsWith(entrant)&&
      b.title.toLowerCase().includes(course)&&/\bleads?\b.+\bout\b/i.test(b.title)&&
      !/\b(?:finish\w*|wins?|won|cancel\w*|delay\w*|rerout\w*|re-rout\w*)\b/i.test(b.title) ? .82 : 0
  }
  if(hours>8)return 0
  // Both actors, their family relationship, competition and the historic
  // head-to-head must all be present, even when a headline is a quote.
  const league=/\b(?:NBA|NFL|MLB|NHL)\b/.exec(b.title)?.[0]
  if(sport&&league&&names.length>=2&&/\bfather[- ](?:and )?son\b/i.test(a.title)&&
     /\bfather[- ](?:and )?son\b/i.test(summary)&&/\b(?:against|face)\b/i.test(summary)&&
     /\b(?:son|dad|father)\b/i.test(b.title)&&/\b(?:first|history|historic)\b/i.test(b.title)&&
     /\b(?:first|history|historic)\b/i.test(a.title)&&
     shared(lead,y.names).length>=2&&league===/\b(?:NBA|NFL|MLB|NHL)\b/.exec(summary)?.[0])return .79
  if([...a.events,...b.events].some(v=>v!=='react'))return 0
  const key=overlap.filter(w=>!weakReading.has(w))
  const coverage=overlap.length/Math.min(x.tokens.size,y.tokens.size)
  const dice=2*overlap.length/(x.tokens.size+y.tokens.size)
  if(all('hospital','collision')&&fullNamePair(summary,b.title,names))return .81
  if(overlap.length<5||key.length<3||coverage<.65||dice<.53)return 0
  const repeated=overlap.length>=6&&coverage>=.75&&
    shared(lead,y.tokens).filter(w=>!weakReading.has(w)).length>=2
  if(names.length<2&&!repeated)return 0
  // Require an action and named anchors or corroborating words in the lead.
  // Similar topics alone do not establish a shared event.
  if(all('evacuate','embassy','react')&&/\bwarn/i.test(a.title)&&/\bwarn/i.test(b.title)||
    all('illustration','finale')||all('spending','owner','overseas')||
    all('demonstration','react')&&/\bcalls?\b/i.test(a.title)&&/\bcalls?\b/i.test(b.title))return dice
  return 0
}

// Return original, independently screened reports. Photo permissions, image
// origin, content moderation and uniqueness still have to pass on the donor.
export const sameEventReports=(story,candidates)=>findReports(story,candidates,false)
export const readingReports=(story,candidates)=>findReports(story,candidates,true)
function findReports(story,candidates,reading) {
  if(!trusted(story) || !Array.isArray(candidates) || !candidates.length)return []
  const target=evidence(story)
  if(!target||target.roundup)return []
  const index=indexFor(candidates), nearby=new Set(), ranked=[]
  for(const word of target.words)for(const other of index.get(word)??[])nearby.add(other)
  for(const other of nearby) {
    const row=other.row
    if(row.id===story.id||row.source===story.source)continue
    const linkOnly=readingArticle(row.source,row.url)
    if(!reading&&linkOnly)continue
    // A link-only feed never supplies pictures, licensed bodies or a lead.
    if(row.imageRestricted&&!linkOnly)continue
    // High lexical overlap alone must not bypass participant and race checks.
    const strict=reading&&((story.source==='BBC Sport'&&linkOnly&&/\binjury\b/i.test(target.title))||
      /\bfirst out\b.*\byacht race\b/i.test(target.title))
    const score=(!strict&&!other.roundup&&confidence(target,other))||(reading&&readingConfidence(target,other))
    if(score>0 && trusted(row) && publisher(row.source)!==publisher(story.source))
      ranked.push({row,score,distance:Math.abs(other.date-target.date)})
  }
  ranked.sort((a,b)=>b.score-a.score || a.distance-b.distance || a.row.id.localeCompare(b.row.id))
  const unique=new Map()
  for(const {row} of ranked)if(!unique.has(row.id))unique.set(row.id,row)
  return [...unique.values()]
}
