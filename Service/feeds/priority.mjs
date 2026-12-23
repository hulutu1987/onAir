import {publicationTime} from './publication.mjs'

const minute=60_000
const breakingWindow=90*minute
const confirmationWindow=60*minute

// Only an editorial prefix in the headline is an explicit alert. "Breaking
// down the numbers", a mention in a quote, and a "Live" page don't qualify.
const alert=/^(?:breaking(?: news)?|just in|news alert|urgent)\s*[:|–—-]\s*(?=\S)/i
const background=/\?|^(?:why|how|what|when|where|inside|opinion|explainer|analysis|editorial|review|recap|commentary|guide|timeline|watch|weekend|live|breaking down)\b|\b(?:anniversary|years? ago|years? (?:on|later)|in retrospect|roundup|weekly|what to know|what we know|what to expect|in brief|explained|lessons from|look back|in review|outlook|resurfaces|drills?|simulation|false alarm|hoax|retrospective|flashback|fact check|mock exercise|investigation into)\b/i
const uncertain=/\b(?:could|might|may|would|if|rumou?rs?|speculation|unconfirmed|unlikely|fears?|expected to|prepares? for|braces? for|plans? to|threatens? to|threat of|vows? to|warns? of possible|denies|rules? out|averted|cancel(?:s|led|ed)|lift(?:s|ed))\b/i

// A subject alone is not a development. Separate concrete consequences from
// event families so ordinary background mentions do not acquire alert styling.
const events=[
  ['quake',/\b(?:earthquake|quake|tsunami)\b/],
  ['disaster',/\b(?:typhoon|hurricane|cyclone|flood\w*|wildfire|bushfire|eruption|landslide|storm)\b/],
  ['accident',/\b(?:crash(?:es)?|derailment|collision|capsizes?|building collapse|bridge collapse)\b/],
  ['conflict',/\b(?:missiles?|drones?|air ?strikes?|shelling|inva(?:des?|sion)|military strikes?|bombardment|bombings?|rocket attacks?|explosions?|blasts?)\b/],
  ['disruption',/\b(?:outage|blackout|power cuts?|cyber ?attacks?|lose power|closes? (?:its )?airspace|ground(?:s|ed) flights)\b/],
  ['emergency',/\b(?:emergency|evacuation|epidemic|pandemic|outbreak)\b/],
  ['diplomacy',/\b(?:cease-?fire|truce|peace (?:deal|treaty|accord)|declaration of war)\b/],
  ['leadership',/\b(?:prime minister|pm|president|government|election|coup|parliament|chancellor)\b/],
  ['markets',/\b(?:central bank|interest rates?|fed|ecb|stock market|trading halt|tariffs?|sanctions?)\b/],
  ['policy',/\b(?:congress|senate|bill|laws?|export controls?|security council|supreme court|referendum)\b/],
  ['summit',/\b(?:summit|meet(?:ing|s)?|talks)\b/]
]
const decision=/\b(?:imposes?|announces?|signs?|agrees?|passes|adopts?|approves?|declares?|enacts?|veto(?:es)?|wins?|resigns?|collapses?|overthrows?|dissolves?|ousted|cuts?|raises?|hikes?|slashes?|overturns?|halts?|ratifies|takes effect|enters into force)\b/
const seismic=/\b(?:magnitude[ -]?|m)(?:6\.[5-9]|[7-9](?:\.\d)?)\b|\b(?:6\.[5-9]|[7-9](?:\.\d)?)[ -]magnitude\b|\btsunami (?:alert|warning)\b/
const toll=/\b(?:(?:[1-9]\d+|dozens|hundreds|thousands)(?: of)?(?: people)? (?:killed|dead|die|missing|evacuated)|(?:kills?|death toll (?:hits|rises to|reaches)) (?:at least )?[1-9]\d+)\b/
const disruption=/\b(?:(?:millions|thousands|nationwide|massive|widespread|across \w+).{0,55}(?:outage|blackout|lose power|without power|flights|grounded)|(?:power cuts?|outage|blackout|disrupt\w*|grounded).{0,55}(?:millions|thousands|nationwide|across \w+))\b/
const emergency=/\b(?:state of emergency|emergency declared|health emergency|evacuation orders?|orders? (?:mass )?evacuations?|mandatory evacuations?|closes? (?:its )?airspace)\b/
const combat=/\b(?:launch(?:es|ed)?|fires?|intercepts?|invades?|hits?|attacks?|strikes?|targets?|kills?|killed|explodes?|destroys?|destroyed|struck|seizes?)\b/
const handover=/\b(?:president|prime minister|pm|government|chancellor|parliament)\b.*\b(?:resigns?|ousted|collapses?|dissolved|toppled)\b|\b(?:wins?|won)\b.*\b(?:election|referendum|presidency)\b|\b(?:military coup|coup d['’][ée]tat)\b/
const economicPolicy=/\b(?:interest rates?|base rate|tariffs?|sanctions?|policy rate)\b/
const stop=new Set(('about across after amid against before breaking down from into over that their this those with near coast '+
  'says said than very just news least more people killed dead injured dozens hundreds thousands millions today live '+
  'hits struck strike strikes attack attacks magnitude strong major powerful quake earthquake tsunami warning issued '+
  'orders alert war emergency blast explosion collapsed collapse government minister president prime city the and new '+
  'launches launch fires missile missiles drone drones targets intercepts nationwide widespread outage blackout').split(' '))

function terms(title) {
  const words=new Set(), names=new Set()
  for(const term of title.match(/\p{L}{3,}|[A-Z]{2}|\d+\.\d+/gu)??[]) {
    const word=term.toLowerCase()
    if(stop.has(word))continue
    words.add(word)
    if(/^\p{Lu}/u.test(term))names.add(word)
  }
  return {words,names}
}
const signature=text=>text.toLowerCase().replace(/[^a-z0-9]/g,'')
function evidence(row,now) {
  // A personal post points to a reported event. It cannot corroborate that
  // event, carry a breaking marker, or trigger a notification of its own.
  if(row.voice||row.platform==='X'||row.platform==='Truth Social')return
  const time=publicationTime(row.publishedAt), age=now-time
  if(!(age>=0&&age<24*60*minute))return
  const raw=row.title.normalize('NFKC').trim()
  const title=raw.replace(alert,'')
  if(background.test(title)||uncertain.test(title))return
  const explicit=raw!==title
  const text=title.toLowerCase()
  const type=events.find(([,pattern])=>pattern.test(text))?.[0]
  const result=decision.test(text)
  const major=toll.test(text)||emergency.test(text)||disruption.test(text)||handover.test(text)||
    (type==='quake' && seismic.test(text)) || (result && (type==='diplomacy'||economicPolicy.test(text)))
  const active=type==='conflict'&&combat.test(text)
  const policy=type==='policy'&&result
  if(!explicit&&!major&&!type)return
  const summary=row.summary??''
  const agency=summary.match(/\b(?:Reuters|Associated Press|AFP|AP)\b/i)?.[0].toLowerCase()
  return {time,explicit,type,major,active,policy,...terms(title),
    outlet:row.source.replace(/^BBC (?:Sport|News)$/,'BBC'),
    syndication:agency==='associated press'?'ap':agency,
    headline:signature(title),lead:signature(summary)}
}

// The same desk, repeated headline or syndicated lead isn't a second signal.
// Require a common development and distinctive headline details within one hour.
function corroborates(a,b) {
  if(!a.type || a.type!==b.type || a.outlet===b.outlet || Math.abs(a.time-b.time)>confirmationWindow ||
     a.headline===b.headline || a.lead && a.lead===b.lead || a.syndication && a.syndication===b.syndication)return false
  let overlap=0, named=false
  for(const word of a.words)if(b.words.has(word)){
    overlap++
    if(a.names.has(word)&&b.names.has(word))named=true
  }
  return named && overlap>=2 && overlap/Math.min(a.words.size,b.words.size)>=0.5
}

// Always recompute after screening and deduplication, including retained items.
// Input order and text are immutable. Neither publishers nor cached flags can
// assign their own machine-readable priority.
export function prioritizeWire(rows,now) {
  const facts=rows.map(row=>evidence(row,now))
  const candidates=Map.groupBy(facts.filter(item=>item?.type),item=>item.type)
  const recentImpact=item=>now-item.time<breakingWindow&&(item.major||item.active)
  return rows.map(({priority:ignored,...row},i)=>{
    const item=facts[i]
    if(!item)return row
    let important=item.explicit||item.major||item.policy
    let urgent=now-item.time<breakingWindow&&item.explicit
    for(const peer of candidates.get(item.type)??[]) {
      if(urgent || important&&!recentImpact(item))break
      if(!corroborates(item,peer))continue
      important=true
      urgent=recentImpact(item)&&recentImpact(peer)
    }
    if(urgent)row.priority='breaking'
    else if(important)row.priority='important'
    return row
  })
}
