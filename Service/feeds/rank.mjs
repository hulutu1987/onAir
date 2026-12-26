import {validVideo} from './video.mjs'
import { publicationTime } from './publication.mjs'

// Normalise common entities and events for title matching across languages.
// These are retrieval hints, never replacements in the displayed text.
const aliases = [
  ['unitedstates', /美国|美方|美军|白宫|\bunited states\b|\bus\b|\bu\.s\b|\bamerican?s?\b|\bwhite house\b/g],
  ['china', /中国|中方|\bchinese\b/g],
  ['russia', /俄罗斯|俄国|俄方|俄军|\brussians?\b/g],
  ['ukraine', /乌克兰|烏克蘭|乌军|乌方|\bukrainians?\b/g],
  ['kyiv', /基[辅輔]|\bkiev\b/g], ['moscow', /莫斯科/g],
  ['chad', /乍得|查德|\bchadians?\b/g], ['boko haram', /博科圣地|博科聖地/g],
  ['cuba', /古巴|\bcubans?\b/g], ['warship', /军舰|軍艦|战舰|戰艦|\bwarships?\b/g],
  ['pakistan', /巴基斯坦|\bpakistanis?\b/g], ['islamabad', /伊斯兰堡|伊斯蘭堡/g],
  ['uk', /英国|英方|\bu\.k\b|\bbritain\b|\bbritish\b/g],
  ['iceland', /冰岛|\bicelandic\b/g], ['egypt', /埃及|\begyptian\b/g], ['sudan', /苏丹|\bsudanese\b/g],
  ['japan', /日本|日方|\bjapanese\b/g],
  ['europe', /欧盟|欧洲|\be\.?u\b|\beuropeans?\b/g],
  ['germany', /德国|德方|\bgermans?\b/g],
  ['france', /法国|法方|\bfrench\b/g],
  ['india', /印度|\bindians?\b/g],
  ['iran', /伊朗|\biranians?\b/g],
  ['israel', /以色列|\bisraelis?\b/g],
  ['gaza', /加沙|加萨/g],
  ['lebanon', /黎巴嫩|\blebanese\b/g],
  ['kuwait', /科威特|\bkuwaiti\b/g], ['iraq', /伊拉克|\biraqi\b/g],
  ['hormuz', /霍尔木兹|荷姆兹/g], ['northkorea', /朝鲜|北韩|\bnorth korea(?:n|ns)?\b/g],
  ['southkorea', /韩国|南韩|\bsouth korea(?:n|ns)?\b/g],
  ['blockade', /封锁|\bblockades?\b/g], ['missile', /飞弹|导弹|\bmissiles?\b/g],
  ['patriot', /爱国者(?=.{0,5}(?:导弹|飞弹|防空|系统|阵地))/g],
  ['irgc', /(?:伊斯兰)?革命卫队/g], ['drone', /无人机|\bdrones?\b/g],
  ['ceasefire', /停火|休战|休戰|\b(?:cease[ -]?fire|truce)\b/g], ['militarybase', /军事基地|\bmilitary base\b/g],
  ['bitcoin', /比特币|\bbtc\b/g], ['ethereum', /以太坊|\beth\b/g],
  ['interestrate', /利率|\binterest rates?\b/g], ['inflation', /通货膨胀|通胀/g],
  ['centralbank', /央行|中央银行|\bcentral banks?\b/g],
  ['beirut', /贝鲁特港?/g],
  ['serbia', /塞尔维亚|\bserbians?\b/g],
  ['taiwan', /台湾|\btaiwanese\b/g],
  ['kerch', /刻赤/g], ['bridge', /大桥|桥梁/g], ['crimea', /克里米亚|\bcrimean\b/g],
  ['trump', /特朗普|川普/g], ['xi', /习近平/g],
  ['putin', /普京|普丁/g], ['zelensky', /泽连斯基|泽伦斯基|\bzelenskyy\b/g],
  ['pm', /总理|首相|\bprime minister\b/g], ['former', /前任|前(?=总理|首相)/g],
  ['arrest', /逮捕|被捕|拘捕|\barrest(?:s|ed)?\b/g], ['corrupt', /腐败|涉贪|贪腐|\bcorruption\b/g],
  ['investigation', /调查|\bprobe\b/g], ['explosion', /爆炸|\b(?:blasts?|explosions?)\b/g],
  ['attack', /袭击|攻击|轰炸|空袭|\battacks?\b|\bstrikes?\b/g],
  ['election', /选举|大选|\belections?\b/g], ['sanction', /制裁|\bsanctions\b/g],
  ['tariff', /关税|\btariffs\b/g], ['export', /出口|\bexports\b/g], ['chip', /芯片|晶片|\bchips\b/g],
  ['nvidia', /英伟达|辉达/g], ['ai', /人工智能|人工智慧/g], ['agent', /智能体|\bagents\b/g],
  ['restrict', /管制|限制|\brestrict(?:s|ions?|ed)?\b/g], ['measures', /措施/g],
  ['wedding', /婚礼/g], ['experiment', /实验|试验|\bexperiments\b/g],
  ['university', /高校|大学|\buniversities\b/g], ['firewall', /翻墙|防火墙/g],
  ['death', /死亡|\bdeaths?\b/g], ['case', /病例|确诊|\bcases\b/g], ['mers', /中东呼吸综合征/g], ['xinjiang', /新疆/g],
  ['earthquake', /地震|\bquake\b/g], ['flood', /洪水|洪灾|\bfloods\b/g],
  ['oil', /石油|原油/g], ['nuclear', /核武|核能|核电/g]
]
const stop = new Set('from that into with after amid during over about their this says will what have than they could year more news live report reports first some does when into before still most country president people killed death dead several 暂时 表示 宣布 消息 报道 全球 最新 已经 今年 首次 国际 世界 发生 目前 进行 计划 通过 成为 指出 总统 可能 影响 将会 希望 继续 如何 关注 中国新闻 当地 时间 今天 第二 第一'.split(' '))
const segment = new Intl.Segmenter('zh', {granularity:'word'})
const geopolitical = new Set(['unitedstates','china','russia','ukraine','uk','japan','europe','germany','france','india','iran','israel','taiwan','gaza','serbia','lebanon','former','pm','attack','arrest','trump','putin','ai','chip'])

const counts = ['zero','one','two','three','four','five','six','seven','eight','nine','ten']
export function keywords(title) {
  let text = title.toLowerCase().replace(/([a-z])['’]s\b/g,'$1').replace(/\b(?:10|[0-9])\b/g, value => counts[Number(value)])
  for (const [token, re] of aliases) text = text.replace(re, ' ' + token + ' ')
  const words = new Set()
  for (const { segment: token, isWordLike } of segment.segment(text)) {
    if (isWordLike && !stop.has(token) && !/^\d+$/.test(token) &&
        (token.length > 2 || /\p{Script=Han}/u.test(token) && token.length > 1 || ['ai','uk','pm','xi'].includes(token))) {
      words.add(token)
    }
  }
  return words
}

export function match(a, b) {
  if (Math.abs(a.date - b.date) > 24*3600_000) return 0
  if (a.title === b.title) return 1
  let shared = 0, specific = 0
  for (const word of a.words) {
    if (!b.words.has(word)) continue
    shared++
    if (!geopolitical.has(word)) specific++
  }
  if (!specific || shared < 2) return 0
  const dice = 2*shared/(a.words.size + b.words.size)
  const coverage = shared / Math.min(a.words.size, b.words.size)
  // Broad topics (e.g. two countries and an industry) and much older follow-ups
  // need a stronger match. A new development can have its own article.
  if (Math.abs(a.date-b.date)>90*60_000 && shared<5 && dice<.62 && coverage<.85) return 0
  // A geographic name alone or a pair of politicians is not an event.
  if (shared >= 3 && (dice >= .39 || coverage >= .6)) return dice
  if (specific >= 2 && a.topic === '健康' && b.topic === '健康' && dice >= .4) return dice
  if (specific >= 2 && (dice >= .54 || coverage >= .75)) return dice
  return 0
}

function clusters(articles) {
  const groups = []
  for (const article of articles) {
    let best = null, high = 0
    for (const group of groups) {
      if (article.platform !== group[0].platform) continue
      const similarity = match(article, group[0])
      if (similarity > high) {
        best = group
        high = similarity
      }
    }
    if (best) {
      if (!best.some(x => x.source === article.source)) best.push(article)
    } else groups.push([article])
  }
  return groups
}

const minute = 60_000
const day = 24 * 60 * minute
const background = /\b(?:opinion|explainer|recap|roundup|year in review|gift guide|podcast|sponsored|newsletter|coupon|shopping guide|best deals|horoscope|top photos|deals of the day)\b|盘点|年终|回顾|行情综述|早报|日报|特价|到手价|立减|优惠|首发价|团购|包邮|预售|促销|开售|限时|新品|开箱/i

// An event can have a social version in Interests and still occupy only one slot on Home.
const publisher = name => String(name ?? '').toLowerCase().trim().replace(/^bbc (?:news|sport)$/, 'bbc')
const distinctText = text => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu,'')
const features = /\b(?:best[- ]value|best (?:of|places|things|tv|hotels)|(?:our |the )?(?:tv |film |music )?editors (?:answer|pick|choose)|answer your questions|top (?:ten|10) (?:films|shows|series|movies)|season finale recap|year[- ]end picks|holiday (?:bases|destinations)|travel guide|what is (?:the|a)|how to (?:watch|buy)|where to watch|livestreaming|gift ideas|sponsored|deals? for|coupon codes?|weekly roundup)\b|攻略|专题回顾|优惠券|購買指南/i
const newscycle = 30 * minute

// A translated location plus a distinctive event is useful for suppressing a
// second Home slot. It is not enough evidence to merge the articles' text.
const places = new Set('unitedstates china russia ukraine uk iceland egypt sudan japan europe germany france india iran israel gaza lebanon beirut serbia taiwan kerch crimea chad kyiv moscow islamabad pakistan cuba'.split(' '))
const events = new Set(['earthquake','explosion','flood','election','sanction','wedding','arrest','ceasefire'])
function sameEvent(a,b) {
  if(a.links.some(link=>b.links.includes(link))) return true
  if (match(a,b) || a.headline===b.headline) return true
  // A screened companion headline can bridge differently worded titles.
  // This affects placement only, never merge body text via a third article.
  if (a.reports.some(r=>match(r,b)) || b.reports.some(r=>match(r,a)))return true
  if (Math.abs(a.date-b.date)>2*3600_000 || a.language===b.language) return false
  let place=false, event=false
  for(const word of a.words) if(b.words.has(word)) {
    if (places.has(word)) place=true
    if (events.has(word)) event=true
  }
  return place && event
}

function story(group, now, trends) {
  const newest = group[0].date
  const effective = x => x.date + (x.language === 'en' && x.date >= newest - 5 * minute &&
    (now-x.date <= day || now-newest > day) ? 5 * minute : 0) +
    (trends && x.date>=newest-3*minute && now-x.date<day && x.imageURL && !x.imageRestricted &&
      x.imageCredit && x.imageSourceURL===x.url ? 3*minute : 0)
  group.sort((a,b) => effective(b)-effective(a) || b.date-a.date)
  const [{date, zh, language, position, words, scope, socialActions, ...article}, ...others] = group
  const related = others.slice(0, 4).filter(x=>publisher(x.source)!==publisher(article.source))
    .map(({title, source, url, publishedAt, platform}) => ({
      title, source, url, publishedAt, ...(platform && {platform})
    }))
  // The post date belongs to the social post alone. Do not date its linked article
  // with that timestamp or count the same outlet as independent corroboration.
  if(article.articleURL && article.platform==='Bluesky') {
    related.unshift({title:article.title,source:article.source,url:article.articleURL,original:true})
    related.splice(4)
  }
  const body = others.filter(x=>related.some(r=>r.url===x.url) && x.summary!==article.summary).slice(0, 2)
    .map(x => x.source + ' · ' + x.publishedAt.slice(0, 16).replace('T', ' ') + ' UTC\n' + x.summary).join('\n\n')
  const ranking = {version:2,language,scope,position,headlineOnly:!!article.headlineOnly}
  if(trends) {
    ranking.version=3
    const signals=trends.get(article.id)
    if(signals)Object.assign(ranking,signals)
  }
  if (Number.isSafeInteger(socialActions)) ranking.socialActions=socialActions
  return {...article, body, related, ranking}
}

const secondary=/\b(?:readers? (?:raise|donate)|charity appeal|still (?:inspire|remember)|opinion|editorial|commentary|what we know|can you guess|our favourite|you need to know)\b|读者捐款|有奖征集|社论|年度回顾/i
function entry(row,now) {
  const meta=row.ranking ?? {}
  const date=Date.parse(row.publishedAt)
  const age=(now-date)/minute
  const language=meta.language ?? (/\p{Script=Han}/u.test(row.title)?'zh':'en')
  const feature=meta.headlineOnly || background.test(row.title) || features.test(row.title) ||
    (meta.version===3 && (secondary.test(row.title) ||
      (/^(?:why|how|can|is|could|will|should|are|what)\b/i.test(row.title) && row.title.endsWith('?'))))
  const disputed=row.review?.status==='flagged'
  const tier=(age>1440 ? 6 : age>120 ? 3 : 0)+(feature?1:0)
  const name=publisher(row.source)
  const headline=distinctText(row.title)
  const outlets=new Set([name]), texts=new Set([headline]), reports=[]
  // Personal posts are links for readers, not independent desks or
  // shared news URLs for clustering the next edition.
  const related=(row.related??[]).filter(ref=>ref.platform!=='X'&&ref.platform!=='Truth Social')
  const links=[row.url,...related.map(x=>x.url),...(row.readingSources??[]).map(x=>x.url)].filter(Boolean)
  // Copies of the same wire headline do not each earn a coverage bonus.
  if(!disputed) for(const r of related) {
    const text=distinctText(r.title)
    const at=Date.parse(r.publishedAt)
    if(!texts.has(text) && Math.abs(date-at)<=newscycle) {
      outlets.add(publisher(r.source))
      if(r.source&&publisher(r.source)!==name)reports.push({title:r.title,date:at,words:keywords(r.title)})
      texts.add(text)
    }
  }
  return {row, date, age, name, language, tier, outlets, texts, disputed,links,headline,reports,
    title:row.title, topic:row.topic, words:keywords(row.title)}
}

function score(entries, activity) {
  const peers=new Map()
  for (const e of entries) {
    const {ranking,platform,handle}=e.row
    if (!platform || !(ranking?.socialActions>=0)) continue
    // Compare only with the same network's posts. A 5-minute prior dampens
    // spikes on a single new post. Hand-imported counts never enter the model.
    e.rate=ranking.socialActions/(5+e.age)
    const key=platform+'|'+(handle??e.name)
    if(!peers.has(key)) peers.set(key,[])
    e.peers=peers.get(key)
    e.peers.push(e.rate)
  }
  // A matching post can inform coverage without taking a second slot or
  // combining unreviewed text into a reviewed article.
  const recent=entries.filter(e=>!e.disputed && e.age<=30 && e.row.review?.sourceStatus==='matched')
  for (const e of recent) for (const other of recent) {
    if(other.row.platform===e.row.platform || other.name===e.name || !match(e,other)) continue
    const text=distinctText(other.title)
    if(!e.texts.has(text)) {
      e.outlets.add(other.name)
      e.texts.add(text)
    }
  }
  for (const e of entries) {
    const {row,age}=e
    const meta=row.ranking ?? {}
    const known=row.review?.sourceStatus==='matched'
    const unverified=row.review?.sourceStatus==='unverified'
    const evidence=e.disputed || unverified ? 0 : Math.min(3,e.outlets.size-1)
    const pace=e.rate>0 && e.peers?.length>=3 ? e.peers.filter(x=>x<e.rate).length/(e.peers.length-1) : 0
    const audience=activity?.get(row.id) ?? 0
    const interest=audience>=3 ? Math.min(3,Math.log2(audience)) : 0
    const placement=2/(1+Math.max(0,meta.position??0))
    const scope=meta.scope==='world'?2:meta.scope==='regional'?1:0
    const hot=meta.version===3
    const trend=hot && !unverified && Number.isFinite(meta.trendBoost)?Math.min(45,Math.max(0,meta.trendBoost)):0
    const feedback=hot && !unverified && Number.isFinite(meta.readerBoost)?Math.min(7,Math.max(-7,meta.readerBoost)):0
    const lift=e.disputed?0:(hot?5:7)*Math.log2(1+evidence)+pace*(unverified?1:3)+interest+trend+feedback
    // Give a corroborated, active story a little longer to compete with
    // incoming single-source posts. Publication time and expiry do not move.
    const corroborated=known&&!e.disputed&&(meta.searchMarkets>=2 ||
      meta.searchMarkets>=1&&meta.trendPlatforms>=1 || evidence>=2)
    const heat=corroborated ? Math.min(1,trend/20) : 0
    const recency=hot ? .65*age-.24*Math.min(age,60)*heat*2**(-age/90) : age
    e.value= -recency - (e.disputed?12:0) + placement + scope + (known?2:unverified?-4:0) + lift*2**(-age/60)
    e.explanation={recentSources:evidence+1,networkMomentum:!e.disputed && pace>=.6,readerInterest:!e.disputed && interest>0}
  }
}

// A greedy choice updates the marginal value of the next story. Soft penalties
// yield to a sufficiently new event. Hard limits relax only to fill an edition.
function choose(entries, preferEnglish, preferred=[], storeEnglish=false) {
  const seen=new Map(), picked=[], excluded=new Set()
  const count=k=>seen.get(k)??0
  const hot=entries.some(e=>e.row.ranking?.version===3)
  const eligible=entries.filter(e=>(e.row.correction ?? e.row.oversight?.correction)?.verdict!=='no' &&
    (!hot || e.age<1440))
  for (const [i,e] of eligible.entries()) {
    const {platform,topic,region}=e.row
    e.keys=['pub:'+e.name,platform?'net:'+platform:null,'topic:'+topic,'region:'+region]
    e.order=i
    e.preferred=preferred.indexOf(e.row.id)
  }
  while(picked.length<10) {
    let best=null
    for (const e of eligible) {
      if (excluded.has(e)) continue
      const [p,n,t,r]=e.keys
      const capped=count(p)>=2 || (n && count(n)>=2)
      const en=preferEnglish && !e.disputed && e.tier===0 && (e.age<=30 || hot && e.row.ranking?.trendBoost>=15) && e.language==='en'
      const bucket=storeEnglish&&capped ? Infinity : e.preferred>=0 ? e.preferred-preferred.length :
        e.tier*3 + (capped?2:en?0:1)
      // Prefer a comparable story from another region after two selections.
      // 'Global' describes no single region. Do not force a regional quota.
      const repeat=hot && e.row.region && e.row.region!=='全球' ? Math.max(0,count(r)-1) : 0
      const utility=e.value-3.5*count(p)-count(n)-Math.min(3,count(t))-Math.min(3,count(r))-
        Math.min(9,2.5*repeat)
      if (!best || bucket<best.bucket || (bucket===best.bucket && utility>best.utility))
        best={e,bucket,utility}
    }
    if(!best) break
    const {e}=best
    picked.push(e)
    for(const k of e.keys) if(k) seen.set(k,count(k)+1)
    excluded.add(e)
    for(const candidate of eligible) if(!excluded.has(candidate) && sameEvent(e,candidate)) excluded.add(candidate)
  }
  // Preserve the selected order for trends. Older readers can still replay
  // the chronological order of previous editions without reinterpreting it.
  return hot||storeEnglish?picked:picked.sort((a,b)=>b.date-a.date || b.value-a.value || a.order-b.order)
}

function arrange(rows,now,limit,activity) {
  const entries=rows.map(row=>entry(row,now))
  score(entries,activity)
  entries.sort((a,b)=>a.tier-b.tier || b.value-a.value || b.date-a.date || a.row.id.localeCompare(b.row.id))
  const global=choose(entries,false), english=choose(entries,true)
  const ordered=[...new Set([...global,...entries])]
  const picks=new Set([...new Set([...global,...english])].slice(0,limit))
  // Keep recent, attributable photo reporting in the topic pool. This
  // reserve cannot displace a single entry in either top-ten ranking.
  const illustrated = new Set()
  for (const item of ordered) {
    if (picks.size >= limit || illustrated.size >= 6) break
    const story = item.row
    if (story.imageURL && story.imageSourceURL === story.url && story.imageCredit &&
        item.age < 1440 && !illustrated.has(story.imageURL)) {
      picks.add(item)
      illustrated.add(story.imageURL)
    }
  }
  // Reserve recent, distinct publisher videos in interests only, after both
  // leaderboards are fixed. Prefer breadth before a second clip per outlet.
  const videoLinks=new Set(), outlets=new Map()
  for(const perOutlet of [1,2])for(const item of ordered){
    if(picks.size>=limit||videoLinks.size>=8)break
    const {source,video,review}=item.row
    if(item.age>=1440||item.disputed||review&&review.sourceStatus!=='matched'||
        !validVideo(video,source)||videoLinks.has(video.url)||(outlets.get(source)??0)>=perOutlet)continue
    videoLinks.add(video.url)
    outlets.set(source,(outlets.get(source)??0)+1)
    picks.add(item)
  }
  for(const [key,min] of [['platform',4],['topic',3],['region',1],['source',1]]) {
    const seen=new Map()
    for(const item of ordered) {
      if(picks.size>=limit) break
      const value=item.row[key]
      if(!value || (seen.get(value)??0)>=min) continue
      picks.add(item)
      seen.set(value,(seen.get(value)??0)+1)
    }
  }
  for(const item of ordered) {
    if(picks.size>=limit) break
    picks.add(item)
  }
  return ordered.filter(e=>picks.has(e)).map((e,i)=>{
    const {englishRank, ...article}=e.row
    const index=english.indexOf(e)
    return {...article, score:picks.size-i,
      ranking:{...article.ranking,...e.explanation,home:global.includes(e)},
      ...(index>=0 && {englishRank:index+1})}
  })
}

export function rankNews(rows,now=Date.now(),limit=160,trends) {
  const byURL=new Map()
  for(const row of rows) {
    const date=publicationTime(row.publishedAt)
    if (!(date<=now && now-date<=(row.platform ? day : 7*day))) continue
    const prior=byURL.get(row.url)
    if (!prior) byURL.set(row.url,{row,date,updated:date})
    else {
      prior.date=Math.min(prior.date,date)
      if (date>prior.updated) Object.assign(prior,{row,updated:date})
    }
  }
  const unique=[...byURL.values()].map(({row,date})=>({
    ...row,date,publishedAt:new Date(date).toISOString(),
    language:row.language ?? (row.zh || /\p{Script=Han}/u.test(row.title)?'zh':'en'),
    words:keywords(row.title)
  })).sort((a,b)=>b.date-a.date || a.id.localeCompare(b.id))
  return arrange(clusters(unique).map(group=>story(group,now,trends)),now,limit)
}

// Rebuild both lists after moderation, reader reports and corrections. Never
// fill a gap with a second presentation of the same story.
export function rankScreened(items,now=Date.now(),limit=160,activity) {
  return arrange(items.filter(x=>x.review?.safety==='passed' && Date.parse(x.publishedAt)<=now),now,limit,activity)
}

// Fill a partial English edition using the same event, source and region
// rules. Keep previously published slots ahead of new collector choices.
export function englishLeads(stories,now,preferred) {
  const entries=stories.map(row=>entry(row,now))
  score(entries)
  return choose(entries,true,preferred,true).map(e=>e.row.id)
}

// Keep pictured leaders in their original order. Fill only vacant slots with
// the same diversity, source, time and duplicate-event rules as the first pass.
export function picturedLeads(stories, now, eventLinks=new Map()) {
  const eligible=stories.filter(row=>row.imageURL && row.review?.safety==='passed' &&
    row.review.sourceStatus==='matched' && Date.parse(row.publishedAt)<=now &&
    now-Date.parse(row.publishedAt)<21*3600000).map(row=>entry(row,now))
  // Two headlines may both have matched the same independently reported
  // event even when their own media URLs and languages differ.
  for(const e of eligible)if(eventLinks.has(e.row.id))e.links.push(...eventLinks.get(e.row.id))
  score(eligible)
  const global=stories.filter(row=>row.ranking?.home).map(row=>row.id)
  const english=stories.filter(row=>row.englishRank).sort((a,b)=>a.englishRank-b.englishRank).map(row=>row.id)
  const front=choose(eligible,false,global)
  const preferred=choose(eligible,true,english)
  if (front.length!==10 || preferred.length!==10) return null
  return [...new Set([...front,...preferred])].map(e=>{
    const {englishRank,...row}=e.row
    const index=preferred.indexOf(e)
    return {...row,ranking:{...row.ranking,home:front.includes(e)},...(index>=0 && {englishRank:index+1})}
  })
}

// Repair only compromised slots of an existing edition. Keep all other
// positions unchanged, including when the two language editions differ.
export function replaceLeads(front,conflicts,reserve,now) {
  const retained=front.filter(r=>!conflicts.has(r.id))
  const used=new Set(front.map(r=>r.id))
  const blocked=retained.map(r=>entry(r,now))
  const choices=reserve.filter(r=>!used.has(r.id) && r.imageURL &&
    r.review?.safety==='passed' && r.review?.sourceStatus==='matched' &&
    now-Date.parse(r.publishedAt)>=0 && now-Date.parse(r.publishedAt)<21*3600000).map(r=>entry(r,now))
  score(choices)
  choices.sort((a,b)=>a.tier-b.tier || b.value-a.value || b.date-a.date)
  const rows=[]
  for(const slot of front) {
    if(!conflicts.has(slot.id)){rows.push(slot);continue}
    const replacement=choices.find(e=>!blocked.some(other=>sameEvent(other,e)))
    if(!replacement)return null
    blocked.push(replacement)
    const {englishRank,...row}=replacement.row
    rows.push({...row,ranking:{...row.ranking,home:slot.ranking.home},
      ...(slot.englishRank && {englishRank:slot.englishRank})})
  }
  return rows
}
