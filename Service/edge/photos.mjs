import {createHash} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {articleID} from '../feeds/parse.mjs'
import {dropCover} from '../feeds/covers.mjs'
import {allowedPublisherImage,deniesImages,imagesRestrictedByHeaders as blocked,publisherPageImages} from '../feeds/publisher-images.mjs'
import {allowedBlueskyImage,publisherLink} from './social.mjs'
import {sources} from '../feeds/sources.mjs'
import {sourceOf} from '../safety/portable.mjs'
import {moderate} from '../community/moderation.mjs'
import {thumbnail,duplicate,blankCard} from './thumbnail.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const day = 86_400_000
const safeID = /^safe-[a-f0-9]{64}$/
const priority = s => s.englishRank ?? (s.ranking?.home ? 11 : 12)
const creditOK = row => !row.imageRestricted && row.review?.safety==='passed' &&
  row.review.sourceStatus==='matched' && sourceOf(row)==='matched'

export function permittedPhoto(story) {
  if (!creditOK(story) || !story.imageCredit || story.url!==story.imageSourceURL ||
      !story.imageURL || deniesImages(story.imageCredit)) return false
  const u = URL.parse(story.imageURL)
  if (!u || u.protocol!=='https:' || u.username || u.password || u.port || u.hash) return false
  if (story.source==='NASA') {
    return /^NASA\/[A-Za-z'. -]{3,90}$/.test(story.imageCredit) &&
      /^https:\/\/www\.nasa\.gov\/wp-content\/uploads\/\d{4}\/\d\d\/[\w-]{6,170}\.jpe?g\?w=960$/i.test(u.href)
  }
  if (story.platform==='Bluesky') {
    if (allowedBlueskyImage(story.imageURL)) return true
    if (!originalArticle(story)) return false
  }
  return allowedPublisherImage(story.source,u.href)
}

const options = (type,ms) => ({redirect:'manual',signal:AbortSignal.timeout(ms),
  headers:{Accept:type,'User-Agent':'newsman/1.0 (news reader)'}})

// A social attachment belongs to its original post. The publisher page can
// supply alternatives only when this exact post links to its own newsroom.
function originalArticle(row) {
  if (!row.platform) {
    const page=URL.parse(row.url)
    return page && sources.some(p=>p.source===row.source &&
      [p.host,'www.'+p.host,new URL(p.feed).hostname].includes(page.hostname)) ? row.url : null
  }
  if(row.platform!=='Bluesky')return null
  const actor=row.handle?.replace(/^@/,'')
  const original=row.related?.find(r=>r.original===true && r.source===row.source &&
    r.url && publisherLink(actor,r.url)===r.url)
  return original && (!row.articleURL || row.articleURL===original.url) ? original.url : null
}

// Read just the publisher head, never store raw HTML or follow a redirect.
async function metadata(row,request) {
  const article=originalArticle(row)
  if(!article)return []
  const r=await request(article,options('text/html',3500))
  if (blocked(r.headers)) {
    row.imageRestricted=true
    await r.body?.cancel()
    return []
  }
  if (!r.ok || !/^text\/html/i.test(r.headers.get('content-type')??'')) {
    await r.body?.cancel()
    return []
  }
  let text=''
  const decoder=new TextDecoder()
  for await(const part of r.body) {
    text+=decoder.decode(part.slice(0,192000-text.length),{stream:true})
    if(/<\/head>|<body\b/i.test(text) || text.length>=192000)break
  }
  const head=text.split(/<\/head>|<body\b/i)[0]
  const choices=publisherPageImages(head,{source:row.source},article)
  if(!choices.length && deniesImages(head))row.imageRestricted=true
  return choices.slice(0,5).map(candidate=>({...candidate,imageSourceURL:row.url}))
}

export async function checkPhoto(env, story, state) {
  // Use exactly the publisher's preview URL. Never forward cookies or
  // credentials. Reject explicit restrictions on the image response too.
  const r = await fetch(story.imageURL,options('image/jpeg',4500))
  const limit = 2_500_000
  if (!r.ok || blocked(r.headers) || !/^image\/(?:jpeg|png|webp|avif)(?:;|$)/i.test(r.headers.get('content-type')??'') ||
      Number(r.headers.get('content-length'))>limit) {
    await r.body?.cancel()
    throw Error('Image unavailable')
  }
  let bytes = 0
  const data = []
  for await (const part of r.body) {
    if ((bytes+=part.byteLength)>limit) throw Error('Image too large')
    data.push(part)
  }
  const result = await thumbnail(Buffer.concat(data),env,state)
  if (blankCard(result.grid)) throw Object.assign(Error('Generic preview'),{code:'GENERIC_PREVIEW'})
  if (result.jpeg.length>260000) throw Error('Thumbnail too large')
  state.attempts++
  await moderate(env,{kind:'link',title:story.title,summary:story.summary,images:[{jpeg:result.jpeg,caption:story.imageCredit}]})
  return result
}

function photoKey(url) {
  const u = new URL(url)
  // Size and format variants are the same asset. Retain other parameters
  // because some image endpoints identify the original in their query.
  for(const key of [...u.searchParams.keys()]) {
    if(/^(w|h|width|height|resize|fit|crop|size|quality|q|format|fm|auto|dpr)$/i.test(key)) u.searchParams.delete(key)
  }
  u.searchParams.sort()
  return hash(u.href)
}

// Store only URL fingerprints, ownership and the moderated preview digest.
// Bytes and the ledger are committed atomically, never user or author photos.
export function photoBatch(previous={}, now=Date.now()) {
  const entries={}, changes={}, ids=new Set(), owners=new Map(), grids=[]
  const today=Math.floor(now/day)
  const pages={}
  const state={today, retryPolicy:2, headerPolicy:2, attempts:previous.today===today ? previous.attempts||0 : 0,
    transforms:previous.today===today ? previous.transforms||0 : 0,entries,pages}
  for (const [key,record] of Object.entries(previous.entries??{})) {
    if (!/^[a-f0-9]{64}$/.test(key) || !record) continue
    if (record.id && safeID.test(record.id)) {
      if (record.grid && blankCard(Buffer.from(record.grid,'base64'))) {
        changes['photos/'+record.id]=null
        entries[key]={retry:now+day}
      } else if (now-record.at>day*2) changes['photos/'+record.id]=null
      else {
        entries[key]=record
        owners.set(record.id,record.story)
        if(record.grid)grids.push({id:record.id,grid:Buffer.from(record.grid,'base64'),story:record.story,
          square:record.square && Buffer.from(record.square,'base64')})
      }
    } else if (record.retry>now && (previous.retryPolicy===2 || record.retry-now>3600000)) entries[key]=record
  }
  for (const id of owners.keys()) delete changes['photos/'+id]
  for(const [id,info] of Object.entries(previous.pages??{})) {
    if(info.until>now && ((info.blocked && previous.headerPolicy===2) || entries[info.key]?.story===id))pages[id]=info
  }

  // A hold reuses the exact moderated bytes. A duplicate, withdrawn
  // permission or missing ledger entry invalidates the saved front page.
  function approved(row) {
    const key=row.imageURL?.slice(7)
    const owner=articleID(row.imageSourceURL)
    return safeID.test(key) && owners.get(key)===owner && !pages[owner]?.blocked
  }
  function collision(id,used) {
    const photo=grids.find(p=>p.id===id)
    return photo && grids.some(x=>used.has(x.id) &&
      (duplicate(photo.grid,x.grid) || duplicate(photo.square,x.square)))
  }
  function conflicts(rows) {
    const used=new Set(), repeated=new Set()
    for(const row of rows) {
      const id=row.imageURL.slice(7)
      if(used.has(id) || collision(id,used))repeated.add(row.id)
      else used.add(id)
    }
    return repeated
  }
  function pin(rows) {
    for(const row of rows) ids.add(row.imageURL.slice(7))
    for(const record of Object.values(entries)) if(ids.has(record.id))record.at=now
  }
  async function attach(rows,env,screen=checkPhoto,request=fetch,extra=new Set()) {
    const started=Date.now()
    const ordered=rows.toSorted((a,b)=>priority(a)-priority(b))
    const metrics=state.last={pages:0,attempted:0,approved:0,duplicates:0,restricted:0,unavailable:0,withheld:0}
    const before=state.attempts
    const recent=new Set(Object.values(entries).filter(x=>x.id && now-x.at<day).map(x=>x.story))
    const plans=[]
    const preferred=/^https:\/\/ichef\.bbci\.co\.uk\/ace\/standard\/240\//
    let rechecks=0
    for(const row of ordered){
      const alternatives=row.imageAlternatives
      delete row.imageAlternatives
      const cached=pages[row.id]
      if(deniesImages(row.imageCredit))row.imageRestricted=true
      if(!creditOK(row) || cached?.blocked) {
        if(!creditOK(row))delete pages[row.id]
        if(cached?.blocked)row.imageRestricted=true
        if(row.imageRestricted && priority(row)<=11)metrics.restricted++
        dropCover(row)
        continue
      }
      const choices=[]
      const home=priority(row)<=11 || extra.has(row.id)
      const plan={row,choices,home,small:preferred.test(row.imageURL),looked:false}
      if(permittedPhoto(row)){
        const {imageURL,imageCredit,imageSourceURL}=row
        choices.push({imageURL,imageCredit,imageSourceURL,key:photoKey(imageURL)})
        if(row.platform==='Bluesky' && Array.isArray(alternatives)) {
          for(const url of alternatives.slice(0,4)) {
            if(allowedBlueskyImage(url))choices.push({imageURL:url,imageCredit,imageSourceURL,key:photoKey(url)})
          }
        }
      }
      if(cached?.credit && !deniesImages(cached.credit)) {
        const first=entries[choices[0]?.key]
        if(!choices.length || plan.small || first&&first.story!==row.id){
          choices.unshift({key:cached.key,imageCredit:cached.credit,imageSourceURL:row.url})
        }
      }
      if(!home && !choices.length && recent.has(row.id) && rechecks<3 && !entries[hash('miss:'+row.id)]) {
        plan.recheck=true
        rechecks++
      }
      dropCover(row)
      plans.push(plan)
    }

    const mine=(choice,row)=>choice && entries[choice.key]?.story===row.id && entries[choice.key].id
    async function discover(list) {
      const queue=list.filter(p=>!p.looked && (p.home || p.recheck) && p.row.source!=='NASA' &&
        !entries[hash('miss:'+p.row.id)] && !p.row.imageRestricted)
      async function next(){
        while(queue.length && metrics.pages<23) {
          const p=queue.shift(),{row,choices}=p
          p.looked=true
          let candidates=[]
          metrics.pages++
          try {candidates=await metadata(row,request)}catch{}
          if(row.imageRestricted){
            choices.length=0
            pages[row.id]={blocked:true,until:now+1800000}
            metrics.restricted++
            continue
          }
          const available=[]
          for(const candidate of candidates) {
            if(!permittedPhoto({...row,...candidate}))continue
            const key=photoKey(candidate.imageURL)
            // A past Home story may retain its approved photo, never acquire
            // an unreviewed replacement just because the page cache expired.
            if(p.recheck && entries[key]?.story!==row.id)continue
            if(!choices.some(c=>c.key===key))available.push({...candidate,key,fromHead:true})
          }
          if(!available.length)entries[hash('miss:'+row.id)]={retry:now+240000}
          if(p.small)choices.unshift(...available)
          else choices.push(...available)
        }
      }
      await Promise.all(Array.from({length:5},next))
    }
    await discover(plans.filter(p=>!mine(p.choices[0],p.row) &&
      (!p.choices.length || p.small || entries[p.choices[0].key])))

    // Spend the moderation budget only once we have actual pixels. Keep a
    // bounded queue per edition even if many sources temporarily fail.
    const homeLimit=Math.min(980,64+Math.floor(now%day/day*980))
    const backgroundLimit=Math.min(240,12+Math.floor(now%day/day*240))
    let downloads=0
    function accept(p,candidate){
      const {row}=p
      const record=entries[candidate.key]
      if(!mine(candidate,row) || ids.has(record.id) || collision(record.id,ids))return false
      if(candidate.fromHead)pages[row.id]={key:candidate.key,credit:candidate.imageCredit,until:now+900000}
      ids.add(record.id)
      record.at=now
      row.imageURL='/media/'+record.id
      row.imageCredit=candidate.imageCredit
      row.imageSourceURL=row.url
      return true
    }
    async function approve({row,choice}) {
      const {imageURL,imageSourceURL,imageCredit}=choice
      if(screen!==checkPhoto)state.attempts++
      return screen(env,{...row,imageURL,imageSourceURL,imageCredit},state)
    }
    async function runRound(list,home) {
      const jobs=new Map()
      for(const p of list) {
        if(p.row.imageURL || p.row.imageRestricted)continue
        for(const choice of p.choices) {
          if(accept(p,choice))break
          if(entries[choice.key] || jobs.has(choice.key) || !choice.imageURL)continue
          jobs.set(choice.key,{row:p.row,choice})
          break
        }
      }
      const pending=[...jobs.entries()]
      const limit=home?homeLimit:backgroundLimit
      while(pending.length && state.attempts<limit && downloads<(home?26:3)){
        if(Date.now()-started>(home?36000:9500))break
        const group=pending.splice(0,Math.min(3,limit-state.attempts,(home?26:3)-downloads))
        downloads+=group.length
        const screened=await Promise.allSettled(group.map(([,job])=>approve(job)))
        for (const [i,[key,{row}]] of group.entries()) {
          const result=screened[i]
          if (result.status!=='fulfilled') {
            const withheld=result.reason?.status===422 || result.reason?.code==='GENERIC_PREVIEW'
            metrics[withheld?'withheld':'unavailable']++
            const delay=withheld?day:home?90000:1800000
            entries[key]={retry:now+delay}
            continue
          }
          const {jpeg,grid,square}=result.value
          const id='safe-'+hash(jpeg)
          if ((owners.has(id) && owners.get(id)!==row.id) ||
              grids.some(x=>x.story!==row.id && (duplicate(grid,x.grid) || duplicate(square,x.square)))) {
            entries[key]={retry:now+day}
            metrics.duplicates++
            continue
          }
          if (!owners.has(id)) changes['photos/'+id]=jpeg.toString('base64')
          owners.set(id,row.id)
          if(grid)grids.push({id,grid,square,story:row.id})
          entries[key]={id,story:row.id,at:now,grid:grid?.toString('base64'),square:square?.toString('base64')}
          metrics.approved++
        }
      }
      for(const p of list){
        if(!p.row.imageURL && !p.row.imageRestricted)p.choices.some(c=>accept(p,c))
      }
    }
    const top=plans.filter(p=>p.home)
    await runRound(top,true)
    const missing=top.filter(p=>!p.row.imageURL && !p.row.imageRestricted)
    if(missing.length && Date.now()-started<30000) {
      await discover(missing)
      for(let i=0;i<3 && missing.some(p=>!p.row.imageURL &&
          p.choices.some(c=>!entries[c.key]));i++)await runRound(missing,true)
    }
    await runRound(plans.filter(p=>!p.home),false)
    metrics.attempted=state.attempts-before
  }
  return {state,changes,ids,attach,approved,pin,conflicts}
}
