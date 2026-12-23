import {XMLParser} from 'fast-xml-parser'
import {decode} from 'he'
import {publicationTime} from '../feeds/publication.mjs'

// Representative market clocks are for comparing local activity, never a
// geolocation inference about an individual reader or a post author.
export const markets={
  US:'America/New_York',CA:'America/Toronto',MX:'America/Mexico_City',BR:'America/Sao_Paulo',
  GB:'Europe/London',FR:'Europe/Paris',DE:'Europe/Berlin',TR:'Europe/Istanbul',
  EG:'Africa/Cairo',NG:'Africa/Lagos',ZA:'Africa/Johannesburg',SA:'Asia/Riyadh',
  IN:'Asia/Kolkata',SG:'Asia/Singapore',ID:'Asia/Jakarta',JP:'Asia/Tokyo',KR:'Asia/Seoul',
  HK:'Asia/Hong_Kong',TW:'Asia/Taipei',AU:'Australia/Sydney',CN:'Asia/Shanghai'
}
const region={US:'北美洲',CA:'北美洲',MX:'北美洲',BR:'南美洲',GB:'欧洲',FR:'欧洲',DE:'欧洲',
  EG:'非洲',NG:'非洲',ZA:'非洲',SA:'中东',TR:'中东',AU:'大洋洲'}
const xml=new XMLParser({ignoreAttributes:true,parseTagValue:false,processEntities:false,maxNestedTags:32})
const array=v=>!v?[]:Array.isArray(v)?v:[v]
const clean=v=>typeof v==='string'?decode(v.slice(0,350)).normalize('NFKC')
  .replace(/<[^>]*>|https?:\/\/\S+|[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,210):''
const minute=60000
const cap=n=>Number.isFinite(n)?Math.max(0,Math.min(1,n)):0
const validTime=(value,now,hours)=>value<=now && now-value<hours*60*minute
export const feeds=[
  ...Object.keys(markets).filter(c=>c!=='CN').map(geo=>({
    key:geo,provider:'Google Trends',geo,url:'https://trends.google.com/trending/rss?geo='+geo})),
  {key:'CN',provider:'Baidu',geo:'CN',url:'https://top.baidu.com/board?tab=realtime'},
  {key:'bluesky',provider:'Bluesky',url:'https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrendingTopics?limit=25'},
  {key:'hn',provider:'Hacker News',url:'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=40'},
  {key:'mastodon',provider:'Mastodon',url:'https://mastodon.social/api/v1/trends/links?limit=20'}
]

function traffic(text) {
  const match=String(text).replace(/[,+\s]/g,'').match(/^([\d.]+)([KM]?)$/i)
  const n=match?Number(match[1])*({K:1000,M:1e6}[match[2].toUpperCase()]??1):0
  return cap(Math.log10(1+n)/6)
}
export function parseSignals(feed,raw,now) {
  if(!raw || raw.length>650000 || /<!DOCTYPE\s+[^>]*\[|<!ENTITY/i.test(raw))return []
  const rows=[]
  function add(text,level,related=[],at=now) {
    const label=clean(text)
    if(label.length<2 || rows.some(x=>x.label===label))return
    const order=1/Math.sqrt(1+rows.length/3)
    const decay=2**(-(now-at)/(120*minute))
    rows.push({label,related:related.map(clean).filter(Boolean).slice(0,3),
      strength:Math.round(100*decay*(.35+.30*order+.35*cap(level)))/100})
  }
  if(feed.provider==='Google Trends') {
    const channel=xml.parse(raw)?.rss?.channel
    if(channel?.link!==feed.url)return []
    for(const item of array(channel.item).slice(0,15)) {
      const at=publicationTime(item.pubDate)
      if(validTime(at,now,12))add(item.title,traffic(item['ht:approx_traffic']),
        array(item['ht:news_item']).map(x=>x['ht:news_item_title']),at)
    }
  } else if(feed.key==='CN') {
    const content=raw.match(/<!--s-data:([\s\S]*?)-->/)?.[1]
    if(!content)return []
    const board=JSON.parse(content).data.cards[0].content.slice(0,35)
    const max=Math.max(1,...board.map(x=>Number(x.hotScore)||0))
    for(const {word,hotScore} of board)add(word,Number(hotScore)/max)
  } else if(feed.key==='bluesky') {
    for(const item of JSON.parse(raw).topics.slice(0,25))add(item.displayName||item.topic,0,[item.description])
  } else if(feed.key==='hn') {
    for(const item of JSON.parse(raw).hits.slice(0,40)){
      const at=publicationTime(item.created_at)
      if(validTime(at,now,24))add(item.title,Math.log1p(item.points+item.num_comments)/7,[],at)
    }
  } else if(feed.key==='mastodon'){
    for(const item of JSON.parse(raw).slice(0,20)) {
      const at=publicationTime(item.published_at)
      const last=item.history?.[0]
      if(validTime(at,now,36) && validTime(Number(last?.day)*1000,now,36))
        add(item.title,Math.log1p(Number(last.accounts))/6,[],at)
    }
  }
  return rows
}
async function read(feed,request,now) {
  // Workers accepts manual/follow. Inspect the status and refuse all 3xx
  // responses instead of allowing a redirect to an unlisted destination.
  const res=await request(feed.url,{redirect:'manual',signal:AbortSignal.timeout(5500),
    headers:{'User-Agent':'newsman/1.0 (public news trends)'}})
  if(!res.ok || Number(res.headers.get('Content-Length'))>650000) {
    await res.body?.cancel()
    throw Error('HTTP '+res.status)
  }
  const decoder=new TextDecoder()
  let bytes=0,raw=''
  for await(const chunk of res.body){
    bytes+=chunk.length
    if(bytes>650000)throw Error('Oversized trend source')
    raw+=decoder.decode(chunk,{stream:true})
  }
  const rows=parseSignals(feed,raw+decoder.decode(),now)
  if(!rows.length)throw Error('No current signals')
  return rows
}
export function marketHour(geo,time){
  return new Intl.DateTimeFormat('en-GB',{timeZone:markets[geo],hour:'2-digit',hourCycle:'h23'}).format(time)
}

// A healthy board can be reused briefly during a partial publisher outage.
// A failure never advances the timestamp on the old sample.
export async function refreshBoards(previous={},now=Date.now(),request=fetch,failures={}) {
  const boards={},jobs=[...feeds]
  async function run(){
    while(jobs.length) {
      const feed=jobs.shift(),prior=previous[feed.key]
      try {
        const rows=await read(feed,request,now)
        const geo=feed.geo
        const hour=geo?marketHour(geo,now):undefined
        const baseline=prior?.hours??{}
        for(const row of rows) {
          const old=prior?.rows.find(x=>x.label===row.label)
          const before=old?.strength
          row.rise=!prior || now-prior.at>30*minute ? 0 :
            old ? Math.max(0,row.strength-before) : .12
        }
        const mean=rows.reduce((n,x)=>n+x.strength,0)/rows.length
        const hours={...baseline}
        let relative=1
        if(geo) {
          const prev=baseline[hour]
          if(prev?.n>=3)relative=Math.min(1.15,Math.max(.85,mean/Math.max(.05,prev.avg)))
          hours[hour]={n:Math.min(999,(prev?.n||0)+1),avg:prev?.avg*.8+mean*.2||mean}
        }
        boards[feed.key]={provider:feed.provider,at:now,rows,geo,hour,hours,
          region:geo?(region[geo]??'亚洲'):undefined,relative}
      }catch(error){
        if(error.name==='TypeError' && !Object.keys(failures).length)
          console.warn('Board read failed',String(error.message).split(/https?:/)[0].slice(0,110))
        failures[feed.key]=/^(?:HTTP \d{3}|No current signals|Oversized trend source)$/.test(error.message)?
          error.message:error.name
        if(prior && validTime(prior.at,now,.5)) boards[feed.key]=prior
      }
    }
  }
  await Promise.all(Array.from({length:5},run))
  return boards
}
