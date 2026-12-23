import {Buffer} from 'node:buffer'
import {decode} from 'he'
import {sources} from './sources.mjs'
import {deniesImages,restrictedImages} from './publisher-images.mjs'
import {portableRisk,unsafeText} from '../safety/portable.mjs'

// Editorial text only. Image credits, a channel-wide license and the presence
// of a full RSS body are never a license for an individual article.
const nasa='NASA', brasil='Agência Brasil'
const rules={
  nasa:{license:'NASA Media Usage Guidelines',licenseURL:'https://www.nasa.gov/nasa-brand-center/images-and-media/'},
  brasil:{license:'Agência Brasil · Reprodução jornalística',licenseURL:'https://agenciabrasil.ebc.com.br/sobre'},
  cc0:{license:'CC0 1.0 Universal',licenseURL:'https://creativecommons.org/publicdomain/zero/1.0/'}
}
const maxBytes=50_000
const fits=value=>typeof value==='string' && value.length<=maxBytes && Buffer.byteLength(value)<=maxBytes
const editorial=sources.filter(p=>!p.platform)
const userFields=['platform','kind','submittedBy','forwardedBy','owner','originalID','original','linkShared','userID','handle','profile','contact','pictures']
const privateRow=row=>!row||typeof row!=='object'||userFields.some(k=>row[k]!=null)
const tidy=s=>s.replace(/\s+/gu,' ').trim()

// Limit NASA to agency-issued releases with a known NASA editorial credit.
// https://www.nasa.gov/news/media-contacts/ and the release editor credits.
const nasaCredits=new Set(['NASA','NASA Headquarters','NASA Office of Communications','Jessica Taveau','Laura Aguiar',
  'Gerelle Dodson','Jennifer Dooren','Alise Fisher','Josh Finch','Karen Fox','James Gannon','Abbey Interrante',
  'Alana Johnson','Aries Keck','Rob Margetta','Elizabeth Shaw','María-José Viñas'])
const brasilCredit=/^(?:(?:Da )?Agência Brasil|[\p{L}][\p{L}\p{M} .’'-]+ [-–—] (?:Repórter|Editor[a]?) da Agência Brasil)$/u
const partner=/\b(?:reuters|associated press|ag[êe]ncia (?:lusa|ansa|france[- ]presse)|afp|xinhua|jet propulsion laboratory|jpl|caltech|guest (?:post|writer|author)|partner content|sponsored content|joint (?:release|statement)|republished from|originally published|courtesy of|com informa[çc][õo]es (?:d[aeo]s?|fornecidas)|em parceria com|conte[uú]do de parceiros|texto de terceiros)\b/iu
const restricted=/©|\b(?:copyright|paywall|subscribers? only|embargoed|no reproduction|permission required|reprodu[çc][ãa]o (?:n[ãa]o autorizada|vedada|proibida)|proibida a reprodu[çc][ãa]o|direitos reservados|uso exclusivo)\b/iu
const blocked=s=>restricted.test(s)||partner.test(s)||deniesImages(s)
const cc0URI=/^https:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0\/?$/
const cc0Field=/^(?:cc:license|creativeCommons:license|dc:rights|dcterms:license|license)$/i

function rights(record,rule){
  let cc0=false
  const fields=Object.create(null)
  for(const [key,value] of Object.entries(record)){
    if(key==='item')continue
    if(!/(?:rights|copyright|restriction|licen[cs]e|permission|termsOfUse|usage)/i.test(key)){
      // The channel grants attributed text republication explicitly. All
      // other notices, including appended restrictions, remain in force.
      fields[key]=rule===rules.brasil&&key==='description'&&typeof value==='string' ?
        value.replace('As notícias podem ser reproduzidas desde que citada a fonte.','') : value
      if(/^(?:description|title|notice|terms|credit|media:credit)$/i.test(key)&&
         (!fits(fields[key])||blocked(decode(fields[key]))))return
      continue
    }
    const claim=typeof value==='string'?value:value?.['@_rdf:resource']??value?.['@_href']??value?.['#text']
    if(!cc0Field.test(key)||typeof claim!=='string'||!cc0URI.test(claim)||
       (typeof value==='object'&&Object.keys(value).length!==1))return
    cc0=true
  }
  if(!restrictedImages(fields))return {cc0}
}

function policy({source,url},byline){
  if(typeof url!=='string'||url.length>2048||!/^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9._/-]+$/.test(url)||
     url.includes('/../')||url.includes('/./')||typeof byline!=='string'||byline.length>140||partner.test(byline))return
  if(source===nasa){
    if(/^https:\/\/www\.nasa\.gov\/news-release\/[a-z0-9-]+\/?$/.test(url)&&nasaCredits.has(byline))return rules.nasa
    return
  }
  if(source===brasil){
    if(/^https:\/\/agenciabrasil\.ebc\.com\.br\/[a-z-]+\/noticia\/\d{4}-(?:0[1-9]|1[0-2])\/[a-z0-9-]+\/?$/.test(url)&&
       brasilCredit.test(byline))return rules.brasil
    return
  }
  // A separate item-level CC0 check runs below before accepting feed text.
  const host=URL.parse(url)?.hostname
  if(byline===source&&editorial.some(p=>p.source===source&&(host===p.host||host==='www.'+p.host))&&
     !/\/(?:users?|members?|profile|forums?|comments?|community|blogs?|posts?|social)\//i.test(url))return rules.cc0
}

const cut=/(?:\.{3}|…|\[\s*(?:\.{3}|…|more)\s*\]|(?:read|see) (?:more|the full (?:article|story))|continue reading|leia (?:mais|também)|continue lendo)\s*[:.»”'"]{0,8}$/iu
const clean=s=>typeof s==='string'&&s.length>0&&s.length<=maxBytes&&s===tidy(s)&&
  !/[<>\p{Cc}\p{Cf}\p{Cs}\uFFFD]/u.test(s)&&!/[<>]/.test(decode(s))&&!cut.test(s)

export function validText(text,row){
  if(privateRow(row)||row.author!=null||!text||typeof text!=='object'||Object.keys(text).length!==4||
     !Object.hasOwn(text,'paragraphs')||!Object.hasOwn(text,'byline')||
     !Object.hasOwn(text,'license')||!Object.hasOwn(text,'licenseURL'))return false
  const {paragraphs,byline,license,licenseURL}=text
  const rule=policy(row,byline)
  if(!rule||rule.license!==license||rule.licenseURL!==licenseURL||!clean(byline)||
     !Array.isArray(paragraphs)||paragraphs.length<2||paragraphs.length>250)return false
  let length=0
  for(const p of paragraphs)if(typeof p!=='string'||(length+=p.length)>maxBytes||!clean(p))return false
  const end=paragraphs.at(-1)
  if(!/[.!?。！？][”"’'»)\]]*$/.test(end)&&!(rule===rules.nasa&&/^https:\/\/(?:[a-z]+\.)*nasa\.gov\/[\w./-]+$/.test(end)))return false
  if(!fits(JSON.stringify(text)))return false
  const fields=[row.title,row.summary,byline,...paragraphs].filter(Boolean)
  if(!fields.every(fits))return false
  const story=fields.join(' ')
  return !blocked(story)&&!unsafeText(story)&&!portableRisk(fields)
}

// Consume a small, balanced subset of publisher HTML. No link destination,
// script, embed, photo description or raw markup enters the response.
// Unknown structures fail as a whole instead of returning an incomplete story.
const containers=new Set(['div','ul','ol','blockquote','figure','figcaption','span','a','b','i','em','strong','sup','sub','small','u'])
const blocks=new Set(['p','li','h2','h3','h4'])
const unsafeMarkup=/<(?:script|style|iframe|object|embed|form|template|noscript|video|audio|textarea)\b|\son\w+\s*=|javascript\s*:/i
const hidden=/\s(?:hidden\b|aria-hidden\s*=\s*["']?true)|(?:display\s*:\s*none|visibility\s*:\s*hidden)/i
const endMarker=/^[-–—]+\s*end\s*[-–—]+$/i
function paragraphs(raw,rule){
  if(!fits(raw))return
  let html=raw.trim()
  if(!html.startsWith('<'))html=decode(html)
  if(!html.startsWith('<')||unsafeMarkup.test(html)||blocked(html))return
  // This publisher embeds navigation between a paragraph's opening tag
  // and its first word. Remove only that labelled, linked recommendations list.
  if(rule===rules.brasil)html=html.replace(/<h3>\s*Notícias relacionadas:\s*<\/h3>\s*<ul>\s*(?:<li>\s*<a\b[^<>]*>[^<>]*<\/a>\s*<\/li>\s*)+<\/ul>/gi,'')
  const stack=[],out=[]
  let line='',muted=0,depth=0
  const parts=/<(\/?)([a-z][a-z0-9]*)(?:\s[^<>]*)?\/?>|[^<]+/igy
  for(let i=0;i<html.length;){
    const token=parts.exec(html)
    if(!token)return
    i=parts.lastIndex
    const [rawTag,closing,name]=token
    if(!name){
      if(muted)continue
      const words=decode(rawTag)
      if(!depth&&words.trim())return
      if(depth)line+=words
      continue
    }
    const tag=name.toLowerCase()
    if(hidden.test(rawTag))return
    if(!closing&&(tag==='br'||tag==='img')){
      if(tag==='br'&&depth&&!muted)line+=' '
      continue
    }
    if(!blocks.has(tag)&&!containers.has(tag))return
    if(!closing){
      if(stack.length>=32||rawTag.endsWith('/>'))return
      stack.push(tag)
      if(tag==='figure'||tag==='figcaption')muted++
      if(blocks.has(tag)){
        if(line.trim())return
        depth++
      }
      continue
    }
    if(stack.pop()!==tag||rawTag.toLowerCase()!=='</'+tag+'>')return
    if(tag==='figure'||tag==='figcaption')muted--
    if(!blocks.has(tag))continue
    depth--
    const value=tidy(line)
    line=''
    if(!value||muted)continue
    // NASA's release ends here. Following blocks are press contacts and navigation.
    if(rule===rules.nasa&&endMarker.test(value))return depth===0?out:undefined
    if(out.length>=250)return
    out.push(value)
  }
  if(!stack.length&&rule!==rules.nasa)return out
}

function matchesHost(value,publisher){
  const url=typeof value==='string'&&URL.parse(value)
  return url&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
    (url.hostname===publisher.host||url.hostname==='www.'+publisher.host)
}

export function feedText(item,publisher,articleURL,rss){
  if(privateRow(publisher)||privateRow(item)||!rss||typeof rss!=='object'||item.author!=null||item.source!=null||
     item['dc:source']!=null||item['dc:contributor']!=null||item['atom:author']!=null||
     !editorial.some(p=>p.source===publisher.source&&p.feed===publisher.feed&&p.host===publisher.host)||
     typeof item.link!=='string'||item.link.length>2048||decode(item.link)!==articleURL||
     typeof item['dc:creator']!=='string'||item['dc:creator'].length>500)return
  const byline=tidy(decode(item['dc:creator']))
  const row={source:publisher.source,url:articleURL,title:item.title}
  const rule=policy(row,byline)
  if(!rule||!matchesHost(articleURL,publisher)||(rss.link!=null&&!matchesHost(rss.link,publisher)))return
  const self=rss['atom:link']
  if(self&&self['@_href']!==publisher.feed&&
     !(rule===rules.brasil&&self['@_href']==='https://agenciabrasil.ebc.com.br/feed/ultimasnoticias/feed.xml'))return
  const grant=rights(item)
  if(!grant||!rights(rss,rule)||(rule===rules.cc0&&!grant.cc0))return
  const raw=item['content:encoded']??(rule===rules.brasil?item.description:undefined)
  const parts=paragraphs(raw,rule)
  if(!parts)return
  const text={paragraphs:parts,byline,...rule}
  if(validText(text,row))return text
}
