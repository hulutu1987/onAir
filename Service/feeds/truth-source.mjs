// The two public news archives are the only inputs. Never fetch a Truth
// Social page, a link inside a post, attachment, transcript or profile.
// https://www.trumpstruth.org/faq publishes the RSS discovery feed.
import {XMLParser,XMLValidator} from 'fast-xml-parser'
import {decode} from 'he'
import {publicationTime} from './publication.mjs'

const rss='https://www.trumpstruth.org/feed'
const cnn='https://ix.cnn.io/data/truth-social/truth_archive.json'
const handle='@realDonaldTrump', via='Trump’s Truth + CNN'
const account='https://truthsocial.com/'+handle+'/'
const original=id=>account+'posts/'+id
const xml=new XMLParser({ignoreAttributes:false,processEntities:false,parseTagValue:false,maxNestedTags:24})
const day=86400000, prefix=131072
const unavailable=()=>{throw Error('Truth archives unavailable')}

function plausible(id,time){
  // Mastodon-style status IDs embed the creation time. This is a consistency
  // check in addition to the two attributed records, never proof of identity.
  return typeof id==='string'&&/^[1-9]\d{17}$/.test(id)&&
    Math.abs(Number(BigInt(id)>>16n)-time)<=1000
}

export function validTruthLink(row){
  if(row?.platform!=='Truth Social'||row.handle!==handle||row.via!==via||
      typeof row.url!=='string'||row.url.length>100||typeof row.publishedAt!=='string')return false
  const id=row.url.slice(-18), time=publicationTime(row.publishedAt)
  return original(id)===row.url&&plausible(id,time)&&row.publishedAt===new Date(time).toISOString()
}

async function download(url,request){
  const json=url===cnn, limit=json?prefix:650000
  const response=await request(url,{redirect:'manual',signal:AbortSignal.timeout(5500),
    headers:{'User-Agent':'onAir/1.0 (public news trends)',Accept:json?'application/json':'application/rss+xml',
      ...(json&&{Range:'bytes=0-'+(prefix-1)})}})
  const part=json&&response.status===206
  const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const validType=json?type==='application/json':['application/rss+xml','application/xml','text/xml'].includes(type)
  if((response.status!==200&&!part)||!validType||response.redirected||
    (response.url&&response.url!==url)||(!json&&Number(response.headers.get('content-length'))>limit)||
    (part&&!/^bytes 0-\d+\/\d+$/.test(response.headers.get('content-range')??''))){
    await response.body?.cancel()
    unavailable()
  }
  // Some CDNs ignore Range. Stop the stream once the bounded prefix is
  // available even when Content-Length describes the full multi-year archive.
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let size=0,data='',partial=part
  for await(const chunk of response.body){
    if(!json&&size+chunk.length>limit)unavailable()
    const bytes=chunk.subarray(0,limit-size)
    size+=bytes.length
    data+=decoder.decode(bytes,{stream:true})
    if(json&&size===limit){partial=true;break}
  }
  if(!partial)data+=decoder.decode()
  if(!data)unavailable()
  return {data,partial}
}

// Only complete top-level JSON records in the initial byte range qualify.
// A post may itself contain quotes, brackets, or escaped JSON strings.
function records({data,partial}){
  if(!partial){
    const rows=JSON.parse(data)
    if(!Array.isArray(rows))unavailable()
    return rows.slice(0,200)
  }
  const start=data.search(/\S/)
  if(data[start]!=='[')unavailable()
  let quoted=false,depth=0,last=-1,n=0
  for(let i=start+1;i<data.length;i++){
    const ch=data[i]
    if(quoted){
      if(ch==='\\')i++
      else if(ch==='"')quoted=false
    }else if(ch==='"')quoted=true
    else if(ch==='{'||ch==='[')depth++
    else if(ch===']'||ch==='}'){
      if(!depth&&ch===']')break
      if(--depth<0)unavailable()
      if(!depth&&ch==='}'){
        last=i
        if(++n>=200)break
      }
    }
  }
  if(last<0)unavailable()
  return JSON.parse(data.slice(0,last+1)+']')
}

function feedItems({data}){
  if(/<!DOCTYPE|<!ENTITY/i.test(data)||XMLValidator.validate(data)!==true)unavailable()
  const channel=xml.parse(data)?.rss?.channel
  if(channel?.link!=='https://www.trumpstruth.org'||channel['atom:link']?.['@_href']!==rss)unavailable()
  return [channel.item].flat().slice(0,100)
}

function prose(value,joinBlocks=false){
  if(typeof value!=='string'||value.length>20000)return ''
  // CNN sometimes omits the separator between adjacent archive paragraphs.
  // Only relax these explicit HTML boundaries, never ordinary word spacing.
  if(joinBlocks)value=value.replace(/<\/p><p>/gi,'')
  const text=decode(value.replace(/<\/?(?:p|br|span|a)\b[^<>]*>/gi,' ')).normalize('NFKC')
    .replace(/\s+/g,' ').replace(/(?: View (?:image|video))+ ?$/i,'').trim()
  // Archive-generated media labels, quoted posts and replies do not furnish
  // an original statement. Do not treat a shared article title as a statement.
  if(text.length<32||/[<>\p{Cc}\p{Cf}\p{Cs}\uFFFD]|https?:\/\/|\bwww\./iu.test(text)||
     /^(?:@|RT\b|retruth\b|repost\b|reply(?:ing)? to\b|quoted (?:post|truth)\b)/i.test(text))return ''
  return text
}
const compare=text=>text.replace(/[‘’]/g,"'").replace(/[“”]/g,'"')

function unambiguous(rows,idOf){
  const byID=new Map()
  for(const row of rows){
    const id=idOf(row)
    if(typeof id==='string')byID.set(id,byID.has(id)?null:row)
  }
  return byID
}
const linked=(value,id)=>value===account+id||value===original(id)
const secondary=row=>Object.keys(row).some(k=>k!=='archive:removed'&&/reply|in_reply|reblog$|retruth|quote|removal|removed$|deleted|reference/i.test(k)
    &&row[k]!=null&&row[k]!==false)

export async function collectTruth({now=Date.now(),request=fetch}={}){
  if(!Number.isFinite(now))return []
  try {
    const [feed,archive]=await Promise.all([download(rss,request),download(cnn,request)])
    const primary=unambiguous(feedItems(feed),r=>r?.['truth:originalId'])
    const matches=unambiguous(records(archive),r=>r?.id)
    const result=[]
    for(const [id,item] of primary){
      const record=matches.get(id)
      if(!item||!record||item['dc:creator']!=='Donald J. Trump'||item['archive:postType']!=='original'||
          item['archive:removed']!=='false'||secondary(item)||secondary(record)||
          item.guid!==item.link||typeof item.link!=='string'||!/^https:\/\/www\.trumpstruth\.org\/statuses\/[1-9]\d{0,14}$/.test(item.link)||
          !linked(item['truth:originalUrl'],id)||!linked(record.url,id))continue
      const time=publicationTime(record.created_at)
      if(!(time<=now&&now-time<day)||!plausible(id,time)||
         Math.floor(time/1000)*1000!==publicationTime(item.pubDate))continue
      const text=prose(item.description)
      const second=compare(prose(record.content))
      if(!text||!second||(compare(text)!==second&&compare(prose(item.description,true))!==second))continue
      // Internal matching only. Never include the text, copied archive HTML
      // or engagement counters in the public source attribution.
      result.push({platform:'Truth Social',handle,url:original(id),publishedAt:new Date(time).toISOString(),
        text:text.slice(0,2000).replace(/[\uD800-\uDBFF]$/,''),via})
    }
    return result.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).slice(0,16)
  }catch{unavailable()}
}
