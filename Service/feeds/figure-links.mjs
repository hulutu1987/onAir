import {XMLParser,XMLValidator} from 'fast-xml-parser'
import {decode} from 'he'
import {deniesImages,restrictedImages} from './publisher-images.mjs'
import {sources} from './sources.mjs'
import {xLink} from './x-source.mjs'

// Discovery only. A URL does not establish authorship, freshness or news value.
// Keep neither the quote nor any other text from the publisher.
const status=/https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/\w{1,15}\/status\/\d{19}\b/i
export const hasFigureLink=html=>status.test(html)
const noLinks=/\b(?:nofollow|noai|notranslate|none|max-snippet\s*:\s*0)\b/i
export const linksDenied=headers=>noLinks.test(headers?.get('x-robots-tag'))
const skip=/(?:^|[^a-z])(?:ads?|advert\w*|sponsor\w*|comments?|byline|author|sidebar|navigation|footer|promo\w*|share|sharing|related\w*|recommend\w*|recirc\w*|more|read[-_ ]?also|see[-_ ]?also|suggest\w*|newsletter|subscribe|widget|hidden|sr[-_ ]?only|visually[-_ ]?hidden|offscreen|paywall|premium|subscriber[-_ ]?only)(?![a-z])/i
const rail=/(?:^|[^a-z])(?:popular|most[-_ ]?(?:read|viewed|shared)|read[-_ ]?next|trending|teasers?|carousel|outbrain|taboola|tags?|breadcrumb|adslot|pagination|more[-_ ]?stories|disclaimer|follow[-_ ]?us)(?![a-z])/i
const hidden=/display:none|visibility:(?:hidden|collapse)|content-visibility:hidden|opacity:0(?:\.0+)?(?:!important)?(?:;|$)|filter:blur\(|clip(?:-path)?:|font-size:0(?:px)?(?:;|$)/i
const restricted=/\b(?:noai|nosnippet|noarchive|noindex|notranslate|max-snippet\s*:\s*0|paywall|subscriber[- ]only|subscription-wall|premium-content)\b|(?:subscribe|sign in|register|log in) to (?:read|continue|unlock)|isAccessibleForFree["'\s:=>]+false|(?:付费|订阅|登录|会员)(?:后|即可|解锁|以|可)?(?:继续阅读|查看全文|阅读全文)/i
const invitation=/^(?:related\b|read (?:also|more)\b|also read\b|see also\b|follow us\b|recommended\b|you may also like|相关阅读|相关推荐|延伸阅读|更多报道)/i
const clean=s=>s.replace(/\s+/g,' ').trim()
const postURL=href=>/[?&](?:url|dest(?:ination)?|target|redirect(?:_uri)?|next|callback)=/i.test(href)?null:xLink(href)
function excluded(get){
  if(['hidden','inert','data-nosnippet','onclick','download'].some(k=>get(k)!=null)||
      /^(?:true|1)$/i.test(get('aria-hidden'))||/\b(?:nofollow|ugc|sponsored)\b/i.test(get('rel'))||
      /^(?:complementary|banner|dialog|alert|menu|button)$/i.test(get('role')))return true
  if(hidden.test((get('style')??'').replace(/\s+|\/\*[^*]*\*\//g,'')))return true
  return ['class','id','role','data-testid','data-component','aria-label'].some(k=>{
    const value=(get(k)??'').replace(/([a-z])([A-Z])/g,'$1 $2')
    return skip.test(value)||rail.test(value)
  })
}
function unique(links){
  const byId=new Map()
  for(const url of links){
    const id=url.split('/').at(-1)
    byId.set(id,byId.has(id)&&byId.get(id)!==url?null:url)
  }
  return [...byId.values()].filter(Boolean).slice(0,8)
}

// The detached reader already selected one complete, visible story. Inline
// links must occur in its extracted paragraphs. A tweet attribution outside a
// paragraph must adjoin one of those paragraphs in the same article body.
export function articleFigureLinks(document,paragraphs){
  try{
    for(const meta of document.querySelectorAll('meta[name="robots" i],meta[name="onair" i],meta[name*="rights" i],meta[name="copyright" i]')){
      const value=meta.getAttribute('content')??''
      if(deniesImages(value)||restricted.test(value)||/\b(?:nofollow|none)\b/i.test(value))return []
    }
    if(deniesImages(paragraphs.join(' ')))return []
    const allowed=new Set(paragraphs)
    const verified=p=>p?.localName==='p'&&allowed.has(clean(p.textContent))&&!invitation.test(clean(p.textContent))
    const links=[]
    let candidates=0
    for(const a of document.querySelectorAll('a[href]')){
      const url=postURL(a.getAttribute('href'))
      if(!url)continue
      if(++candidates>64)break
      if(!clean(a.textContent)||a.closest('aside,header,footer,nav,form,dialog,button,details,menu,figcaption,script,style,template,noscript,iframe,svg,canvas')||
          !a.closest('article,main,[role="article"],[role="main"],[itemprop="articleBody"],[data-article-body],[data-testid="article-body"],.article-body,.article-content,.entry-content,.storyline-wrapper,.wysiwyg--all-content,#storytext'))continue
      let visible=true,depth=0
      for(let e=a;e;e=e.parentElement)if(++depth>75||excluded(key=>e.getAttribute(key))){visible=false;break}
      if(!visible||[...a.querySelectorAll('*')].some(e=>excluded(key=>e.getAttribute(key))))continue
      const embed=a.closest('blockquote.twitter-tweet')
      if(embed){
        const block=embed.closest('figure')??embed
        if(!verified(block.previousElementSibling)&&!verified(block.nextElementSibling))continue
      }else if(a.closest('figure')||!verified(a.closest('p')))continue
      links.push(url)
    }
    return unique(links)
  }catch{return []}
}

// RSS supplies HTML in a string. Accept a bounded, balanced subset, retaining
// ancestor information so a link from a hidden block cannot become a citation.
const options={unpairedTags:['img','hr','br','source','wbr'],allowBooleanAttributes:true}
const parser=new XMLParser({...options,preserveOrder:true,ignoreAttributes:false,processEntities:false,
  parseTagValue:false,trimValues:false,maxNestedTags:32})
const inline=new Set(['span','em','strong','b','small','i','u','sup','sub','time','a'])
function fromFragment(raw){
  if(!raw.includes('<'))raw=decode(raw)
  if(/<\s*[!?]|<(?:meta|style)\b/i.test(raw))return []
  if(!/<(?:article|section|div|figure|p|blockquote)\b/i.test(raw))raw='<p>'+raw+'</p>'
  const xml='<root>'+raw+'</root>'
  if(XMLValidator.validate(xml,options)!==true)return []
  const links=[]
  function visit(node,parent,depth){
    if(depth>32)throw Error()
    if(node['#text']!=null)return node['#text']
    const tag=Object.keys(node)[0],children=node[tag],attrs=node[':@']??{}
    const get=k=>attrs['@_'+k]==null?null:decode(String(attrs['@_'+k]))
    if(Object.keys(attrs).some(k=>k!==k.toLowerCase())||excluded(get))return ''
    const tweet=tag==='blockquote'&&/(?:^|\s)twitter-tweet(?:\s|$)/.test(get('class'))
    if(tag==='figure'){
      for(const child of children)if(child.blockquote&&/(?:^|\s)twitter-tweet(?:\s|$)/.test(child[':@']?.['@_class']))
        visit(child,null,depth+1)
      return ''
    }
    if(!inline.has(tag)&&!tweet&&!['root','article','section','div','p','blockquote'].includes(tag))return ''
    const block=tweet||tag==='p'
    const current=block?[]:inline.has(tag)?parent:null
    const text=children.map(child=>visit(child,current,depth+1)).join('')
    if(tag==='a'&&current&&clean(text)){
      const url=postURL(get('href'))
      if(url)current.push(url)
      return ''
    }
    if(block&&current.length&&!invitation.test(clean(text))&&(tweet||clean(text).length>=8))links.push(...current)
    return text
  }
  visit(parser.parse(xml)[0],null,0)
  return links
}

export function feedFigureLinks(item,publisher,url,rss){
  try{
    const fields=[item['content:encoded'],item.description].filter(s=>typeof s==='string')
    if(!fields.some(s=>s.length<=80_000&&status.test(s))||fields.some(s=>s.length>80_000||restricted.test(s)))return []
    const {source,feed,host}=publisher
    if(!sources.some(p=>p.source===source&&p.feed===feed&&p.host===host&&!p.platform))return []
    const u=URL.parse(url)
    if(!u||u.href!==url||u.protocol!=='https:'||u.host!==host&&u.host!=='www.'+host||u.username||u.password||
        u.hash||u.search||u.pathname.length<3||/%25|%2f|%5c/i.test(u.pathname)||
        /\/\/|[?#\\\p{Cc}]|\/(?:users?|members?|profile|forums?|comments?|community|posts?|social|login|signin|account|redirect|proxy|share|api|feed|go|out)(?:\/|$)/iu.test(decodeURIComponent(u.pathname)))return []
    if(restrictedImages(rss)||restrictedImages(item)||[rss,item].some(n=>noLinks.test(n?.robots??n?.['media:robots'])))return []
    return unique(fields.filter(s=>status.test(s)).flatMap(fromFragment))
  }catch{return []}
}
