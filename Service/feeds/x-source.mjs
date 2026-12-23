// Private input to the trends service. A link in a reviewed public news page
// is a discovery hint only. Only X Publish can attribute that link. No X
// timeline, user sessions, redirects, scripts, pixels or private API calls.
import {decode} from 'he'

// Editorial watch list. A handle or a display name alone is insufficient.
// These names are not a ranking factor or an endorsement of a post.
export const xPeople=Object.freeze({
  '@realdonaldtrump':'Donald J. Trump','@jdvance':'JD Vance','@marcorubio':'Marco Rubio',
  '@barackobama':'Barack Obama','@joebiden':'Joe Biden','@kamalaharris':'Kamala Harris',
  '@berniesanders':'Bernie Sanders','@aoc':'Alexandria Ocasio-Cortez','@tedlieu':'Ted Lieu',
  '@markwarner':'Mark Warner','@repstephenlynch':'Stephen F. Lynch','@hawleymo':'Josh Hawley',
  '@marshablackburn':'Marsha Blackburn','@davidsacks':'David Sacks','@adamkinzinger':'Adam Kinzinger',
  '@antonioguterres':'António Guterres','@vonderleyen':'Ursula von der Leyen','@kajakallas':'Kaja Kallas',
  '@zelenskyyua':'Volodymyr Zelenskyy','@emmanuelmacron':'Emmanuel Macron','@keir_starmer':'Keir Starmer',
  '@aliciakearns':'Alicia Kearns','@pritipatel':'Priti Patel','@davidaltonhl':'David Alton',
  '@berndlange':'Bernd Lange','@_friedrichmerz':'Friedrich Merz','@giorgiameloni':'Giorgia Meloni',
  '@sanchezcastejon':'Pedro Sánchez','@narendramodi':'Narendra Modi','@netanyahu':'Benjamin Netanyahu',
  '@rterdogan':'Recep Tayyip Erdoğan','@albomp':'Anthony Albanese','@markjcarney':'Mark Carney',
  '@lulaoficial':'Lula','@jmilei':'Javier Milei','@claudiashein':'Claudia Sheinbaum',
  '@cyrilramaphosa':'Cyril Ramaphosa','@williamsruto':'William Samoei Ruto',
  '@elonmusk':'Elon Musk','@sama':'Sam Altman','@satyanadella':'Satya Nadella','@sundarpichai':'Sundar Pichai',
  '@tim_cook':'Tim Cook','@billgates':'Bill Gates','@jeffbezos':'Jeff Bezos','@ajassy':'Andy Jassy',
  '@demishassabis':'Demis Hassabis','@karpathy':'Andrej Karpathy','@ylecun':'Yann LeCun',
  '@drfeifei':'Fei-Fei Li','@gdb':'Greg Brockman','@amasad':'Amjad Masad','@davidbaszucki':'David Baszucki',
  '@levie':'Aaron Levie','@troyhunt':'Troy Hunt','@emollick':'Ethan Mollick','@saranormous':'Sarah Guo',
  '@pmarca':'Marc Andreessen','@vinodkhosla':'Vinod Khosla','@mcuban':'Mark Cuban',
  '@raydalio':'Ray Dalio','@billackman':'Bill Ackman','@cathiedwood':'Cathie Wood',
  '@lagarde':'Christine Lagarde','@kgeorgieva':'Kristalina Georgieva','@elerianm':'Mohamed A. El-Erian',
  '@saylor':'Michael Saylor','@brian_armstrong':'Brian Armstrong','@vitalikbuterin':'Vitalik Buterin',
  '@jack':'Jack Dorsey','@cz_binance':'Changpeng Zhao',
  '@cristiano':'Cristiano Ronaldo','@kingjames':'LeBron James','@imvkohli':'Virat Kohli',
  '@serenawilliams':'Serena Williams','@rogerfederer':'Roger Federer','@djokernole':'Novak Djokovic',
  '@lewishamilton':'Lewis Hamilton','@kmbappe':'Kylian Mbappé','@stephencurry30':'Stephen Curry',
  '@taylorswift13':'Taylor Swift','@rihanna':'Rihanna','@ladygaga':'Lady Gaga','@beyonce':'Beyoncé',
  '@shakira':'Shakira','@dualipa':'Dua Lipa','@jamesgunn':'James Gunn','@kojima_hideo':'Hideo Kojima'
})
const aliases={
  '@zelenskyyua':['Volodymyr Zelenskyy / Володимир Зеленський'],
  '@netanyahu':['Benjamin Netanyahu - בנימין נתניהו'],
  '@repstephenlynch':['Rep. Stephen F. Lynch'],'@marshablackburn':['Sen. Marsha Blackburn'],
  '@davidaltonhl':['Lord (David) Alton'],'@pritipatel':['Priti Patel MP'],'@aliciakearns':['Alicia Kearns MP'],
  '@vitalikbuterin':['vitalik.eth'],'@jack':['jack'],'@cz_binance':['CZ BNB'],
  '@kojima_hideo':['小島秀夫','小島秀夫 HIDEO_KOJIMA']
}
const via='X oEmbed', day=86_400_000
const directories=['https://www.techmeme.com/','https://mediagazer.com/']
const blocksDiscovery=/\b(?:nofollow|noai|nosnippet|none|max-snippet\s*:\s*0)\b/i
const dateLabel=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'long',day:'numeric',timeZone:'UTC'})

// Input pages can include share parameters. Never pass them to another
// endpoint. Only an ASCII handle, and the verbatim decimal post ID, survive.
export function xLink(value){
  if(typeof value!=='string'||value.length>1024||/[\s\\\p{Cc}\p{Cf}]/u.test(value))return null
  const m=value.match(/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/([1-9]\d{18})(?:\/(?:photo|video)\/[1-4])?\/?(?:\?[^#<>"']{1,600})?(?:#[a-z0-9_-]{1,48})?$/i)
  if(!m)return null
  const actor=m[1].toLowerCase()
  if(!Object.hasOwn(xPeople,'@'+actor))return null
  return 'https://x.com/'+actor+'/status/'+m[2]
}

// Preserve Snowflake IDs as strings until extracting their timestamp.
// https://docs.x.com/fundamentals/x-ids
const created=url=>Number(BigInt(url.split('/').at(-1))>>22n)+1288834974657
const author=url=>'@'+url.split('/')[3]
export function validXLink(row){
  const url=xLink(row?.url)
  return !!url&&url===row.url&&row.platform==='X'&&row.handle===author(url)&&
    row.via===via&&row.publishedAt===new Date(created(url)).toISOString()
}

async function read(request,url,json) {
  const limit=json?32000:900000
  const response=await request(url,{redirect:'manual',signal:AbortSignal.timeout(json?2500:2850),
    headers:{'User-Agent':'onAir/1.0 (news reader)',Accept:json?'application/json':'text/html'}})
  const type=(response.headers.get('content-type')??'').split(';')[0].trim().toLowerCase()
  if(response.status!==200||type!==(json?'application/json':'text/html')||
      (!json&&blocksDiscovery.test(response.headers.get('x-robots-tag')))||
      Number(response.headers.get('content-length'))>limit) {
    await response.body?.cancel()
    return ''
  }
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let raw='',size=0
  for await(const chunk of response.body){
    if((size+=chunk.byteLength)>limit)return ''
    raw+=decoder.decode(chunk,{stream:true})
  }
  return raw+decoder.decode()
}

async function discover(endpoint,request) {
  try{
    const html=await read(request,endpoint,false)
    const links=new Set()
    for(const meta of html.matchAll(/<meta\s[^<>]*\b(?:robots|onair)\b[^<>]*>/gi)){
      if(blocksDiscovery.test(meta[0]))return []
    }
    for(const m of html.matchAll(/<a\b[^<>]{0,320}?\shref\s*=\s*["'](https:\/\/(?:x|twitter)\.com\/[a-z0-9_]{1,15}\/status\/\d{19})["'][^<>]{0,320}>/gi)) {
      if(/\b(?:nofollow|sponsored|ugc|hidden|inert|data-nosnippet)\b/i.test(m[0]))continue
      const url=xLink(m[1])
      if(url)links.add(url)
      if(links.size>=100)break
    }
    return [...links]
  }catch{return []}
}

function cleanName(value){
  if(typeof value!=='string'||value.length>120||/[<>\p{Cc}\p{Cf}]/u.test(value))return ''
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}\uFE0F]/gu,'')
}

// The embed HTML is untrusted and never executed or published. Read only the
// single attribution and the visible message, never quote cards or media.
function parse(result,url) {
  if(!result||result.possibly_sensitive||result.protected||typeof result.html!=='string'||result.type!=='rich'||result.version!=='1.0'||
      result.provider_name!=='X'||result.provider_url!=='https://x.com'||xLink(result.url)!==url)return
  const handle=author(url),name=cleanName(result.author_name)
  if(typeof result.author_url!=='string'||result.author_url.toLowerCase()!=='https://x.com/'+handle.slice(1)||
     !name||![xPeople[handle],...(aliases[handle]??[])].some(n=>name===cleanName(n)))return
  const markup=result.html.trim()
  if(markup.length>16000||
     /\s(?:on\w+|style|hidden|aria-hidden|data-conversation)\s*=/i.test(markup))return
  const line=markup.match(/^<blockquote class="twitter-tweet"(?: data-dnt="true")?>\s*<p(?: lang="[a-z-]+")?(?: dir="(?:ltr|rtl|auto)")?>([\s\S]*?)<\/p>\s*&mdash; ([^<>]{1,200}) \(@([a-z0-9_]{1,15})\) <a href="([^"]{1,1024})">([^<>]{1,40})<\/a><\/blockquote>$/i)
  if(!line||/<(?!\/?(?:a|br)\b)/i.test(line[1])||'@'+line[3].toLowerCase()!==handle||cleanName(decode(line[2]))!==name||
      xLink(decode(line[4]))!==url||line[5]!==dateLabel.format(created(url)))return
  const text=decode(line[1].replace(/<br\s*\/?>/gi,' ').replace(/<\/?a\b[^<>]*>/gi,''))
    .replace(/(?:https?:\/\/|pic\.twitter\.com\/)\S+/gi,' ').replace(/\s+/gu,' ').trim()
  if(text.length<18||text.length>2000||/[<>\p{Cc}\p{Cf}\uFFFD]/u.test(text)||
    /^(?:@|RT\b|MT\s+@)|\b(?:sponsored|paid partnership)\b|#(?:ad|sponsored)\b/i.test(text))return
  return {platform:'X',handle,url,publishedAt:new Date(created(url)).toISOString(),text,via}
}

async function resolve(url,request) {
  // Registered provider https://oembed.com/providers.json. Resolve an
  // already known public post only. Never follow arbitrary outbound URLs.
  const endpoint='https://publish.x.com/oembed?url='+encodeURIComponent(url)+'&omit_script=true&dnt=true'
  try {
    const raw=await read(request,endpoint,true)
    if(raw)return parse(JSON.parse(raw),url)
  }catch{}
}

// Only screened publisher/RSS links supplied by the server belong here.
// Reserve slots for new people while avoiding repeated probes of one author.
export async function collectX({now=Date.now(),request=fetch,links=[],priority=[]}={}) {
  if(!Number.isSafeInteger(now)||now<0)return []
  const preferred=new Set(Array.isArray(priority)?priority.slice(0,64).map(v=>typeof v==='string'?v.toLowerCase():''):[])
  const incoming=Array.isArray(links)?links.slice(0,512).map(xLink).filter(Boolean):[]
  const more=await Promise.all(directories.map(endpoint=>discover(endpoint,request)))
  const sources=new Set(incoming)
  const all=[...new Set([...incoming,...more.flat()])]
    .filter(url=>created(url)<=now&&now-created(url)<day)
  const score=url=>(preferred.has(author(url))?2:0)+(sources.has(url)?1:0)
  all.sort((a,b)=>score(b)-score(a)||created(b)-created(a))
  const actors=new Set(),ids=new Set(),queue=[]
  for(const url of all) {
    const actor=author(url),id=url.split('/').at(-1)
    if(actors.has(actor)||ids.has(id))continue
    actors.add(actor)
    ids.add(id)
    queue.push(url)
  }
  // Six direct picks and a rotating pair from the remaining candidates.
  const selected=queue.slice(0,6),others=queue.slice(6)
  if(others.length) {
    const start=Math.floor(now/600000)*2%others.length
    for(let i=0;i<Math.min(2,others.length);i++)selected.push(others[(start+i)%others.length])
  }
  const reports=new Array(selected.length)
  let next=0
  async function run(){
    while(next<selected.length){
      const i=next++
      reports[i]=await resolve(selected[i],request)
    }
  }
  await Promise.all([run(),run(),run(),run()])
  return reports.filter(Boolean)
}
