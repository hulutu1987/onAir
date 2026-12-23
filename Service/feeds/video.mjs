import {decode} from 'he'
import {deniesImages,restrictedImages} from './publisher-images.mjs'

// Publisher-selected enclosures and players only. Never forward markup, cookies,
// player query strings, signed URLs, advertisements or an arbitrary embed host.
const rules={
  mp4:/^https:\/\/video\.euronews\.com\/mp4\/(?:[\w-]+\/){1,10}[\w-]+\.mp4$/,
  hls:/^https:\/\/video(?:us)?\.cgtn\.com\/news\/(?:[\w-]+\/){2,9}[\w-]+\.m3u8$/,
  youtube:/^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{11}$/
}
const supports={mp4:['Africanews','Euronews'],hls:['CGTN'],youtube:['NASA','PC Gamer','GameSpot','AnimeTV']}
export function validVideo(v,source) {
  return !!v&&typeof v==='object'&&Object.keys(v).length===3&&v.source===source&&
    typeof v.url==='string'&&v.url.length<512&&typeof v.kind==='string'&&Object.hasOwn(rules,v.kind)&&
    supports[v.kind].includes(source)&&rules[v.kind].test(v.url)
}
export const videoDenied=text=>/\b(?:noembed|noindex|noarchive|nosnippet|no-video|paywall|subscriber-only|max-video-preview\s*:\s*0)\b/i.test(text)
export function feedVideo(item,source){
  if(restrictedImages(item))return
  const sections=[]
  for(const value of [item['content:encoded'],item.description].flat()){
    const text=typeof value==='string'?value:value?.['#text']
    if(!text||typeof text!=='string')continue
    if(text.length>300000)return
    const raw=text.includes('&lt;')?decode(text):text
    if(deniesImages(raw)||videoDenied(raw))return
    sections.push(raw)
  }
  const player=(kind,url)=>{
    const v={kind,url,source}
    return validVideo(v,source)?v:undefined
  }
  for(const enc of [item.enclosure,item['media:content']].flat()){
    if(enc?.['@_type']==='video/mp4'&&typeof enc['@_url']==='string'){
      const clip=player('mp4',enc['@_url'].replace(/^http:/,'https:'))
      if(clip)return clip
    }
  }
  for(const raw of sections){
    const body=raw.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
    for(const m of body.matchAll(/<(video|source|iframe)\b[^<>]{0,1300}?\s(?:data-lazy-)?src=["'](https:\/\/[^"'< >]{1,512})["'][^<>]{0,1200}>/gi)){
      if(/\b(?:hidden|sponsor(?:ed)?|advert(?:isement)?|related|nofollow)\b/i.test(m[0]))continue
      if(m[1].toLowerCase()!=='iframe'){
        const clip=player('hls',m[2])
        if(clip)return clip
      }else{
        const id=/^https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})(?:\?|$)/.exec(m[2])?.[1]
        if(id)return player('youtube','https://www.youtube-nocookie.com/embed/'+id)
      }
    }
    const id=/<div\s+class=["']wp-block-embed__wrapper["']>\s*https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})\s*<\/div>/i.exec(body)?.[1]
    if(id)return player('youtube','https://www.youtube-nocookie.com/embed/'+id)
  }
}
