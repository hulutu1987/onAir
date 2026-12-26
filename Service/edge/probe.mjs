import {DOMParser} from 'linkedom/worker'
import {comparableHeadline} from '../feeds/parse.mjs'
import {safePage} from '../feeds/reading.mjs'
import {imagesRestrictedByHeaders} from '../feeds/publisher-images.mjs'
import {articleFigureLinks,hasFigureLink,linksDenied} from '../feeds/figure-links.mjs'
import {inspectDocument} from './probe-script.mjs'

const maxBytes=2_500_000
function denied(value){
  let applies=true
  for(let rule of (value??'').toLowerCase().split(',')){
    const agent=rule.match(/^\s*([a-z*0-9./_-]+)\s*:\s*/)
    if(agent&&!['max-snippet','max-video-preview','max-image-preview','unavailable_after'].includes(agent[1])){
      applies=/^(?:\*|all|onair.*)$/.test(agent[1])
      rule=rule.slice(agent[0].length)
    }
    if(applies&&/(?:^|\s)(?:noarchive|nosnippet|noindex|noai|notranslate|none|max-snippet\s*:\s*0)(?:\s|$)/.test(rule))return true
  }
  return false
}
function style(e){
  // Detached DOM. Never run remote CSS, script, embeds or resource loads.
  const s=e.style
  return {filter:s.filter??'',display:s.display,opacity:s.opacity,visibility:s.visibility,contentVisibility:s.contentVisibility}
}
function comparable(s){
  return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
}
// A long shared phrase cannot cancel a change of amount or direction.
function conflict(a,b) {
  const figures=s=>s.normalize('NFKC').replace(/(?<=\d),(?=\d{3}\b)/g,'').match(/\d+(?:\.\d+)?/g)??[]
  const x=figures(a),y=figures(b)
  if(x.length&&y.length&&(x.length!==y.length||x.some((v,i)=>v!==y[i])))return true
  const no=/\b(?:not|never|denies|denied|won['’]t|isn['’]t|doesn['’]t|didn['’]t)\b|否认|否認|并未|不會|不会/i
  if(no.test(a)!==no.test(b))return true
  const up=/\b(?:raises?|raised|hikes?|surges?|rises?|rose|increases?|increased|approves?|approved)\b|加息|上调|上涨|上漲|批准/i
  const down=/\b(?:cuts?|falls?|fell|drops?|lowers?|declines?|decreases?|rejects?|rejected)\b|降息|下调|下跌|否决/i
  return up.test(a)&&down.test(b)||down.test(a)&&up.test(b)
}
function matches(title,heading) {
  if(!heading||heading.length>512)return false
  // Feed parsing simplifies Chinese titles. Compare both sides in the same
  // script without modifying the original article or author credit.
  title=comparableHeadline(title)
  heading=comparableHeadline(heading)
  const a=comparable(title),b=comparable(heading)
  if(!a||!b||a!==b&&conflict(title,heading))return false
  if(a===b||Math.min(a.length,b.length)>=12&&(b.includes(a)||a.includes(b)))return true
  // Social previews, shortened headlines and publisher suffixes can differ.
  const pairs=x=>new Set(Array.from({length:x.length-1},(_,i)=>x.slice(i,i+2)))
  const left=pairs(a),right=pairs(b)
  let n=0
  for(const p of left)if(right.has(p))n++
  return n>=6 && 2*n>=.68*(left.size+right.size)
}

// Return measurements and optional canonical post URLs. The Worker, its cache and the
// published channels never receive a publisher's HTML or unlicensed copy.
export function inspectHTML(html,title,allowLinks=true) {
  if(!html||html.length>maxBytes||html.includes('\u0000')||!/<\/body\s*>/i.test(html))return null
  const document=new DOMParser().parseFromString(html,'text/html')
  if(document.querySelectorAll('*').length>45000)return null
  const heading=(document.querySelector('article h1,main h1')??document.querySelector('h1'))?.textContent
  const headings=heading&&comparable(heading).length>=8?[heading]:
    [document.querySelector('meta[property="og:title" i]')?.getAttribute('content'),document.title]
  if(!headings.some(h=>matches(title,h)))return null
  if(denied(document.querySelector('meta[name="robots" i]')?.getAttribute('content')))return null
  const result=JSON.parse(inspectDocument(document,style))
  if(result.status!=='ok')return null
  const paragraphs=result.paragraphs
  const text=paragraphs.join('')
  const zh=/\p{Script=Han}/u.test(text)&&text.match(/\p{Script=Han}/gu).length>text.length*.25
  if(text.includes('\ufffd')||text.length<(zh?220:650)||
      new Set(paragraphs.filter(p=>p.length>=(zh?24:48))).size<3)return null
  const figureLinks=allowLinks&&hasFigureLink(html)?articleFigureLinks(document,paragraphs):[]
  return {paragraphs:paragraphs.length,characters:text.length,...(figureLinks.length&&{figureLinks})}
}

export async function probe(page,request=fetch){
  if(!safePage(page))return null
  try {
    const response=await request(page.url,{redirect:'manual',signal:AbortSignal.timeout(4800),
      headers:{Accept:'text/html,application/xhtml+xml','User-Agent':'onAir/1.0 (news reader)'}})
    const type=response.headers.get('content-type')??''
    if(response.status!==200||denied(response.headers.get('x-robots-tag'))||
        !/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(type)||
        Number(response.headers.get('content-length'))>maxBytes){
      await response.body?.cancel()
      return null
    }
    const parts=[]
    let length=0
    for await(const part of response.body){
      if((length+=part.byteLength)>maxBytes)return null
      parts.push(part)
    }
    const data=Buffer.concat(parts)
    const charset=(type+' '+data.toString('ascii',0,1024)).match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]??'utf-8'
    return inspectHTML(new TextDecoder(charset).decode(data),page.title,
      !response.redirected&&(!response.url||response.url===page.url)&&
      !linksDenied(response.headers)&&!imagesRestrictedByHeaders(response.headers))
  }catch{return null}
}
